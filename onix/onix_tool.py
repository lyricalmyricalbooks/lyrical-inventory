#!/usr/bin/env python3
"""Free DIY ONIX 3.1 / 3.0 XML generator and validator for Lyricalmyrical Books.

Uses Python standard library for generation and data-quality checks.
If `lxml` is installed (for example in the local `.venv`), also validates output
against EDItEUR's official Issue 75 XSD schemas stored under `schemas/`.
"""

from __future__ import annotations

import argparse
import csv
import datetime as dt
import io
import json
import re
import sys
from dataclasses import dataclass, field
from pathlib import Path
from typing import Dict, List, Optional, Tuple
from urllib.parse import urlparse
import urllib.request
import xml.etree.ElementTree as ET


ROOT_DIR = Path(__file__).resolve().parent
DEFAULT_CONFIG = ROOT_DIR / "publisher.json"
DEFAULT_CSV = ROOT_DIR / "catalog.csv"
DEFAULT_OUT_DIR = ROOT_DIR / "out"
_REPO_COVERS_DIR = ROOT_DIR.parent / "public" / "onix" / "covers"
DEFAULT_COVERS_DIR = _REPO_COVERS_DIR if _REPO_COVERS_DIR.exists() else ROOT_DIR / "covers"

SCHEMA_PATHS = {
    "3.1": ROOT_DIR
    / "schemas"
    / "3.1"
    / "ONIX_BookProduct_3.1_XSDs+codes_Issue_75"
    / "ONIX_BookProduct_3.1_reference.xsd",
    "3.0": ROOT_DIR
    / "schemas"
    / "3.0"
    / "ONIX_BookProduct_3.0_XSDs+codes_Issue_75"
    / "ONIX_BookProduct_3.0_reference.xsd",
}

STRICT_SCHEMA_PATHS = {
    "3.1": ROOT_DIR
    / "schemas"
    / "3.1_strict"
    / "ONIX_BookProduct_3.1_strict_XSDs+codes_Issue_75"
    / "ONIX_BookProduct_3.1_reference_strict.xsd",
    "3.0": ROOT_DIR
    / "schemas"
    / "3.0_strict"
    / "ONIX_BookProduct_3.0_strict_XSDs+codes_Issue_75"
    / "ONIX_BookProduct_3.0_reference_strict.xsd",
}

NAMESPACES = {
    "3.1": "http://ns.editeur.org/onix/3.1/reference",
    "3.0": "http://ns.editeur.org/onix/3.0/reference",
}

VALID_IMAGE_FORMATS = {
    ".jpg": "D502",
    ".jpeg": "D502",
    ".png": "D503",
    ".gif": "D501",
    ".webp": "D509",
    ".jp2": "D506",
}

# BookNet Canada (BiblioShare) rejects cover images longer than this on either side.
MAX_COVER_PX = 2500

VALID_PRODUCT_FORMS = {"BB", "BC", "BG", "BH", "BZ", "EA", "EB", "AJ", "ZB"}
VALID_NOTIFICATION_TYPES = {"01", "02", "03", "04", "05"}
VALID_PUBLISHING_STATUS = {"00", "01", "02", "03", "04", "05", "06", "07", "08", "09", "10", "11"}
VALID_AVAILABILITY = {"10", "11", "12", "20", "21", "22", "23", "30", "31", "32", "33", "34", "40", "41", "42", "43", "45", "46", "51"}
VALID_MARKET_PUBLISHING_STATUS = {f"{i:02d}" for i in range(19)}
VALID_RETURNS_CODES = {"Y", "N", "C", "S"}

# Product forms that are digital, so a carton quantity makes no sense (and strict ONIX forbids it).
DIGITAL_PRODUCT_FORMS = {"AJ", "EA", "EB"}
# BookNet Canada (rule 701) expects a carton quantity on every physical book and accepts 1 when it is unknown.
UNKNOWN_PACK_QUANTITY = "1"


@dataclass
class Issue:
    severity: str  # "ERROR" or "WARNING"
    record: str
    field: str
    message: str


@dataclass
class BuildReport:
    included_count: int = 0
    skipped_count: int = 0
    issues: List[Issue] = field(default_factory=list)
    xsd_valid: Optional[bool] = None
    xsd_errors: List[str] = field(default_factory=list)
    strict_xsd_valid: Optional[bool] = None
    strict_xsd_errors: List[str] = field(default_factory=list)

    @property
    def errors(self) -> List[Issue]:
        return [i for i in self.issues if i.severity == "ERROR"]

    @property
    def warnings(self) -> List[Issue]:
        return [i for i in self.issues if i.severity == "WARNING"]


def normalize_isbn13(raw: str) -> str:
    return re.sub(r"[-\s]", "", (raw or "").strip())


def is_valid_isbn13(isbn: str) -> bool:
    digits = normalize_isbn13(isbn)
    if len(digits) != 13 or not digits.isdigit():
        return False
    if not (digits.startswith("978") or digits.startswith("979")):
        return False
    total = sum(int(d) * (1 if idx % 2 == 0 else 3) for idx, d in enumerate(digits[:12]))
    check = (10 - (total % 10)) % 10
    return check == int(digits[12])


def parse_bool(val: str) -> bool:
    return (val or "").strip().lower() in {"1", "true", "yes", "y"}


def split_list(val: str, sep: str = ";") -> List[str]:
    return [item.strip() for item in (val or "").split(sep) if item.strip()]


def parse_contributors(raw: str) -> List[Dict[str, str]]:
    """Parse contributors formatted as 'Role|NamesBeforeKey|KeyNames|Website|CountryCode' separated by ';'."""
    result: List[Dict[str, str]] = []
    for chunk in split_list(raw, ";"):
        parts = [p.strip() for p in chunk.split("|")]
        role = parts[0] if len(parts) > 0 and parts[0] else "A08"
        names_before = parts[1] if len(parts) > 1 else ""
        key_names = parts[2] if len(parts) > 2 else ""
        website = parts[3] if len(parts) > 3 else ""
        country_code = parts[4].upper() if len(parts) > 4 else ""
        if not key_names and names_before:
            key_names = names_before
            names_before = ""
        if key_names:
            result.append(
                {
                    "role": role,
                    "names_before": names_before,
                    "key_names": key_names,
                    "website": website,
                    "country_code": country_code,
                }
            )
    return result


def detect_image_format(url: str) -> Tuple[str, str]:
    """Return (extension, ONIX List178 code) from a URL path."""
    path = urlparse(url or "").path
    # Firebase Storage encodes '/' as '%2F' in the object path.
    ext = Path(path.replace("%2F", "/").replace("%2f", "/")).suffix.lower()
    code = VALID_IMAGE_FORMATS.get(ext, "")
    return ext, code


def date_format_code(date_str: str) -> Optional[str]:
    d = (date_str or "").strip()
    if re.fullmatch(r"\d{8}", d):
        try:
            dt.datetime.strptime(d, "%Y%m%d")
            return "00"
        except ValueError:
            return None
    if re.fullmatch(r"\d{6}", d):
        try:
            dt.datetime.strptime(d, "%Y%m")
            return "01"
        except ValueError:
            return None
    if re.fullmatch(r"\d{4}", d):
        return "05"
    return None


def validate_price(raw: str) -> Optional[str]:
    text = (raw or "").strip()
    if not text:
        return None
    try:
        num = float(text)
    except ValueError:
        return None
    if num < 0:
        return None
    return f"{num:.2f}"


def add_el(parent: ET.Element, tag: str, text: Optional[str] = None, **attrs: str) -> ET.Element:
    el = ET.SubElement(parent, tag, attrs)
    if text is not None:
        el.text = text
    return el


def load_config(path: Path) -> Dict:
    with path.open("r", encoding="utf-8") as f:
        return json.load(f)


def load_catalog(path: Path) -> List[Dict[str, str]]:
    with path.open("r", encoding="utf-8-sig", newline="") as f:
        return list(csv.DictReader(f))


def audit_row(row: Dict[str, str], seen_isbns: Dict[str, str], seen_refs: Dict[str, str]) -> Tuple[bool, List[Issue]]:
    """Validate one CSV row. Returns (should_include, issues)."""
    issues: List[Issue] = []
    title = (row.get("title") or "").strip()
    label = title or (row.get("record_reference") or "").strip() or "<untitled>"
    include = parse_bool(row.get("include_in_feed", "true"))

    if not include:
        isbn_raw = normalize_isbn13(row.get("isbn13", ""))
        if not isbn_raw:
            issues.append(Issue("WARNING", label, "include_in_feed", "Skipped (no ISBN-13 yet). Register a free ISBN via LAC CISS to list this title."))
        else:
            issues.append(Issue("WARNING", label, "include_in_feed", "Skipped (include_in_feed is false)."))
        return False, issues

    isbn = normalize_isbn13(row.get("isbn13", ""))
    if not isbn:
        issues.append(Issue("ERROR", label, "isbn13", "Missing ISBN-13. Set include_in_feed=false until assigned."))
    elif not is_valid_isbn13(isbn):
        issues.append(Issue("ERROR", label, "isbn13", f"Invalid ISBN-13 check digit or prefix: {row.get('isbn13')}"))
    elif isbn in seen_isbns:
        issues.append(Issue("ERROR", label, "isbn13", f"Duplicate ISBN-13 (already used by {seen_isbns[isbn]})."))
    else:
        seen_isbns[isbn] = label

    ref = (row.get("record_reference") or "").strip()
    if ref:
        if ref in seen_refs:
            issues.append(Issue("ERROR", label, "record_reference", f"Duplicate RecordReference (already used by {seen_refs[ref]})."))
        else:
            seen_refs[ref] = label

    if not title:
        issues.append(Issue("ERROR", label, "title", "Title is required."))

    notif = (row.get("notification_type") or "03").strip()
    if notif not in VALID_NOTIFICATION_TYPES:
        issues.append(Issue("ERROR", label, "notification_type", f"Unsupported NotificationType '{notif}' (expected 01-05)."))

    pform = (row.get("product_form") or "").strip().upper()
    if pform not in VALID_PRODUCT_FORMS:
        issues.append(Issue("ERROR", label, "product_form", f"Invalid or unsupported ProductForm '{pform}' (use BB=Hardcover, BC=Paperback)."))

    # Contributors
    contributors = parse_contributors(row.get("contributors", ""))
    contrib_stmt = (row.get("contributor_statement") or "").strip()
    if not contributors and not contrib_stmt:
        issues.append(Issue("WARNING", label, "contributors", "No contributor listed (emitting <NoContributor/>)."))

    # Physical specs (strongly recommended for trade/shipping)
    missing_dims = [f for f in ("height_mm", "width_mm", "thickness_mm", "weight_gr") if not (row.get(f) or "").strip()]
    if missing_dims:
        issues.append(Issue("WARNING", label, ",".join(missing_dims), "Missing physical specs (recommended by bookstores & distributors)."))
    for df in ("height_mm", "width_mm", "thickness_mm", "weight_gr"):
        raw = (row.get(df) or "").strip()
        if raw:
            try:
                if float(raw) <= 0:
                    issues.append(Issue("ERROR", label, df, f"Must be > 0, got '{raw}'."))
            except ValueError:
                issues.append(Issue("ERROR", label, df, f"Must be numeric, got '{raw}'."))

    pages = (row.get("pages") or "").strip()
    if not pages:
        issues.append(Issue("WARNING", label, "pages", "Missing page count."))
    elif not pages.isdigit() or int(pages) <= 0:
        issues.append(Issue("ERROR", label, "pages", f"Page count must be a positive integer, got '{pages}'."))

    pack_qty = (row.get("pack_quantity") or "").strip()
    if pack_qty and (not pack_qty.isdecimal() or int(pack_qty) <= 0):
        issues.append(Issue("ERROR", label, "pack_quantity", f"Pack quantity must be a positive whole number, got '{pack_qty}'."))

    # Descriptions
    short_desc = (row.get("short_description") or "").strip()
    if len(short_desc) > 350:
        issues.append(Issue("ERROR", label, "short_description", f"Short description is {len(short_desc)} chars (ONIX List 153 code 02 limit is 350)."))
    if not (row.get("long_description") or "").strip():
        issues.append(Issue("WARNING", label, "long_description", "Missing long description."))

    # Subjects
    if not (row.get("bisac_main") or "").strip():
        issues.append(Issue("WARNING", label, "bisac_main", "Missing main BISAC subject code (needed for North America)."))
    if not (row.get("thema_main") or "").strip():
        issues.append(Issue("WARNING", label, "thema_main", "Missing main Thema subject code (needed for Europe/global)."))

    # Dates
    pub_date = (row.get("publication_date") or "").strip()
    dfmt = date_format_code(pub_date)
    if not dfmt:
        issues.append(Issue("ERROR", label, "publication_date", f"Invalid publication_date '{pub_date}' (use YYYY, YYYYMM, or YYYYMMDD)."))
    elif dfmt == "05":
        issues.append(Issue("WARNING", label, "publication_date", f"Year-only pub date '{pub_date}' — confirm exact YYYYMMDD when possible."))

    # Status / availability consistency
    pub_status = (row.get("publishing_status") or "04").strip()
    avail = (row.get("product_availability") or "20").strip()
    if pub_status not in VALID_PUBLISHING_STATUS:
        issues.append(Issue("ERROR", label, "publishing_status", f"Unsupported PublishingStatus '{pub_status}'."))
    if avail not in VALID_AVAILABILITY:
        issues.append(Issue("ERROR", label, "product_availability", f"Unsupported ProductAvailability '{avail}'."))
    if pub_status == "04" and avail in {"40", "46", "51"}:
        issues.append(Issue("WARNING", label, "publishing_status", f"Status is Active (04) while availability is {avail} — confirm if temporarily out of stock (31) or out of print (07)."))
    if pub_status == "07" and avail in {"20", "21"}:
        issues.append(Issue("ERROR", label, "product_availability", f"Status is Out of Print (07) but availability is {avail} (Available/In stock)."))

    # Cover image
    cover_url = (row.get("cover_image_url") or "").strip()
    local_jpg = DEFAULT_COVERS_DIR / f"{isbn}.jpg" if isbn else None
    has_local_jpg = bool(local_jpg and local_jpg.exists())
    if not cover_url:
        issues.append(Issue("WARNING", label, "cover_image_url", "Missing cover image URL."))
    else:
        ext, fmt_code = detect_image_format(cover_url)
        if not fmt_code:
            issues.append(Issue("WARNING", label, "cover_image_url", f"Unrecognized cover image format '{ext or 'none'}'. Prefer JPEG (.jpg)."))
        elif fmt_code == "D509":
            if has_local_jpg:
                issues.append(Issue("WARNING", label, "cover_image_url", f"Remote cover URL is WebP (D509), though local JPEG exists at covers/{isbn}.jpg for SFTP upload."))
            else:
                issues.append(Issue("WARNING", label, "cover_image_url", "Cover image is WebP (D509). Valid in ONIX, but many older retailers/aggregators require JPEG (.jpg / D502)."))
        elif fmt_code == "D503":
            if has_local_jpg:
                issues.append(Issue("WARNING", label, "cover_image_url", f"Remote cover URL is PNG (D503), though local JPEG exists at covers/{isbn}.jpg for SFTP upload."))
            else:
                issues.append(Issue("WARNING", label, "cover_image_url", "Cover image is PNG (D503). Valid, though JPEG (.jpg / D502) is most widely accepted."))

    # Prices
    price_cad = (row.get("price_cad") or "").strip()
    if not price_cad:
        issues.append(Issue("ERROR", label, "price_cad", "CAD price is required."))
    elif validate_price(price_cad) is None:
        issues.append(Issue("ERROR", label, "price_cad", f"Invalid CAD price '{price_cad}'."))
    for pfield in ("price_usd", "price_eur"):
        pval = (row.get(pfield) or "").strip()
        if pval and validate_price(pval) is None:
            issues.append(Issue("ERROR", label, pfield, f"Invalid price '{pval}'."))

    ret = (row.get("returnable") or "").strip().upper()
    if ret and ret not in VALID_RETURNS_CODES:
        issues.append(Issue("ERROR", label, "returnable", f"Invalid returnable code '{ret}' (use N, Y, C, or S)."))

    # Manual notes check
    note = (row.get("notes") or "").strip()
    if "CONFIRM" in note.upper() or "TODO" in note.upper():
        issues.append(Issue("WARNING", label, "notes", note))

    return True, issues


def build_product_element(row: Dict[str, str], config: Dict, release: str) -> ET.Element:
    prod = ET.Element("Product")
    isbn = normalize_isbn13(row["isbn13"])
    ref_prefix = config.get("record_reference_prefix", "com.lyricalmyricalbooks.onix")
    rec_ref = (row.get("record_reference") or "").strip() or f"{ref_prefix}.{isbn}"
    notif = (row.get("notification_type") or "03").strip()

    add_el(prod, "RecordReference", rec_ref)
    add_el(prod, "NotificationType", notif)
    add_el(prod, "RecordSourceType", "01")  # Publisher
    add_el(prod, "RecordSourceName", config["publisher_name"])

    # Product identifiers: GTIN-13 (03) and ISBN-13 (15)
    for id_type in ("03", "15"):
        pid = add_el(prod, "ProductIdentifier")
        add_el(pid, "ProductIDType", id_type)
        add_el(pid, "IDValue", isbn)

    # Block 1: DescriptiveDetail
    dd = add_el(prod, "DescriptiveDetail")
    add_el(dd, "ProductComposition", "00")
    add_el(dd, "ProductForm", row["product_form"].strip().upper())

    # Physical measures: emit metric (mm/gr) plus US customary (in/oz) per EDItEUR Weights & Dimensions APPNOTE.
    measure_specs = [
        ("01", "height_mm", "mm"),
        ("02", "width_mm", "mm"),
        ("03", "thickness_mm", "mm"),
        ("08", "weight_gr", "gr"),
    ]
    for m_type, col, unit in measure_specs:
        val = (row.get(col) or "").strip()
        if val:
            m = add_el(dd, "Measure")
            add_el(m, "MeasureType", m_type)
            add_el(m, "Measurement", val)
            add_el(m, "MeasureUnitCode", unit)
            if unit == "mm":
                m_in = add_el(dd, "Measure")
                add_el(m_in, "MeasureType", m_type)
                add_el(m_in, "Measurement", f"{round(float(val) / 25.4, 2):.2f}")
                add_el(m_in, "MeasureUnitCode", "in")
            elif unit == "gr":
                m_oz = add_el(dd, "Measure")
                add_el(m_oz, "MeasureType", m_type)
                add_el(m_oz, "Measurement", f"{round(float(val) / 28.3495, 1):.1f}")
                add_el(m_oz, "MeasureUnitCode", "oz")

    com = (row.get("country_of_manufacture") or "").strip().upper()
    if com:
        add_el(dd, "CountryOfManufacture", com)

    # TitleDetail
    td = add_el(dd, "TitleDetail")
    add_el(td, "TitleType", "01")
    te = add_el(td, "TitleElement")
    add_el(te, "TitleElementLevel", "01")
    prefix = (row.get("title_prefix") or "").strip()
    title = (row.get("title") or "").strip()
    subtitle = (row.get("subtitle") or "").strip()
    if prefix and title.lower().startswith(prefix.lower() + " "):
        add_el(te, "TitlePrefix", prefix)
        add_el(te, "TitleWithoutPrefix", title[len(prefix) + 1 :].strip())
    elif prefix:
        add_el(te, "TitlePrefix", prefix)
        add_el(te, "TitleWithoutPrefix", title)
    else:
        # TitleText is deprecated: say outright that there is no leading article instead.
        add_el(te, "NoPrefix")
        add_el(te, "TitleWithoutPrefix", title)
    if subtitle:
        add_el(te, "Subtitle", subtitle)

    # Contributors
    contributors = parse_contributors(row.get("contributors", ""))
    contrib_stmt = (row.get("contributor_statement") or "").strip()
    if contributors:
        for seq, c in enumerate(contributors, start=1):
            cel = add_el(dd, "Contributor")
            add_el(cel, "SequenceNumber", str(seq))
            add_el(cel, "ContributorRole", c["role"])
            # Retailers and aggregators display PersonName; the parts below drive sorting.
            add_el(cel, "PersonName", f'{c["names_before"]} {c["key_names"]}'.strip())
            inverted = f'{c["key_names"]}, {c["names_before"]}' if c["names_before"] else c["key_names"]
            add_el(cel, "PersonNameInverted", inverted)
            if c["names_before"]:
                add_el(cel, "NamesBeforeKey", c["names_before"])
            add_el(cel, "KeyNames", c["key_names"])
            if c["website"]:
                w = add_el(cel, "Website")
                add_el(w, "WebsiteRole", "06")  # Contributor's own website
                add_el(w, "WebsiteLink", c["website"])
            if c.get("country_code"):
                cp = add_el(cel, "ContributorPlace")
                add_el(cp, "ContributorPlaceRelator", "08")  # Citizen of
                add_el(cp, "CountryCode", c["country_code"])
        if contrib_stmt:
            add_el(dd, "ContributorStatement", contrib_stmt)
    elif contrib_stmt:
        cel = add_el(dd, "Contributor")
        add_el(cel, "SequenceNumber", "1")
        add_el(cel, "ContributorRole", "A08")  # By (photographer)
        add_el(cel, "UnnamedPersons", "04")  # Various
        add_el(dd, "ContributorStatement", contrib_stmt)
    else:
        add_el(dd, "NoContributor")

    # Edition
    ed_num = (row.get("edition_number") or "").strip()
    ed_stmt = (row.get("edition_statement") or "").strip()
    if ed_num:
        add_el(dd, "EditionNumber", ed_num)
    if ed_stmt:
        add_el(dd, "EditionStatement", ed_stmt)

    # Languages
    langs = split_list(row.get("languages", "eng"))
    for lang in langs:
        lel = add_el(dd, "Language")
        add_el(lel, "LanguageRole", "01")
        add_el(lel, "LanguageCode", lang.lower())

    # Extent (page count)
    pages = (row.get("pages") or "").strip()
    if pages:
        ex = add_el(dd, "Extent")
        add_el(ex, "ExtentType", "11")  # Content page count (ideal for photobooks)
        add_el(ex, "ExtentValue", pages)
        add_el(ex, "ExtentUnit", "03")  # Pages

    # Subjects: BISAC (10), Thema (93), Keywords (20)
    bisac_main = (row.get("bisac_main") or "").strip()
    if bisac_main:
        s = add_el(dd, "Subject")
        add_el(s, "MainSubject")
        add_el(s, "SubjectSchemeIdentifier", "10")
        add_el(s, "SubjectCode", bisac_main)
    for b in split_list(row.get("bisac_other", "")):
        s = add_el(dd, "Subject")
        add_el(s, "SubjectSchemeIdentifier", "10")
        add_el(s, "SubjectCode", b)

    thema_main = (row.get("thema_main") or "").strip()
    if thema_main:
        s = add_el(dd, "Subject")
        add_el(s, "MainSubject")
        add_el(s, "SubjectSchemeIdentifier", "93")
        add_el(s, "SubjectCode", thema_main)
    thema_qualifier_map = {"1": "94", "2": "95", "3": "96", "4": "97", "5": "98", "6": "99"}
    for t in split_list(row.get("thema_other", "")):
        scheme_id = thema_qualifier_map.get(t[:1], "93")
        s = add_el(dd, "Subject")
        add_el(s, "SubjectSchemeIdentifier", scheme_id)
        add_el(s, "SubjectCode", t)

    keywords = (row.get("keywords") or "").strip()
    if keywords:
        s = add_el(dd, "Subject")
        add_el(s, "SubjectSchemeIdentifier", "20")
        add_el(s, "SubjectHeadingText", keywords)

    # Audience (01 = General/trade)
    aud = add_el(dd, "Audience")
    add_el(aud, "AudienceCodeType", "01")
    add_el(aud, "AudienceCodeValue", "01")

    # Block 2: CollateralDetail
    short_desc = (row.get("short_description") or "").strip()
    long_desc = (row.get("long_description") or "").strip()
    cover_url = (row.get("cover_image_url") or "").strip()
    sample_urls = split_list(row.get("sample_image_urls", ""))
    if short_desc or long_desc or cover_url or sample_urls:
        cd = add_el(prod, "CollateralDetail")
        if short_desc:
            tc = add_el(cd, "TextContent")
            add_el(tc, "TextType", "02")
            add_el(tc, "ContentAudience", "00")
            add_el(tc, "Text", short_desc)
        if long_desc:
            tc = add_el(cd, "TextContent")
            add_el(tc, "TextType", "03")
            add_el(tc, "ContentAudience", "00")
            add_el(tc, "Text", long_desc)
        if cover_url:
            sr = add_el(cd, "SupportingResource")
            add_el(sr, "ResourceContentType", "01")  # Front cover 2D
            add_el(sr, "ContentAudience", "00")
            add_el(sr, "ResourceMode", "03")  # Image
            rv = add_el(sr, "ResourceVersion")
            add_el(rv, "ResourceForm", "02")  # Downloadable file
            _, fmt_code = detect_image_format(cover_url)
            if fmt_code:
                rvf = add_el(rv, "ResourceVersionFeature")
                add_el(rvf, "ResourceVersionFeatureType", "01")
                add_el(rvf, "FeatureValue", fmt_code)
            add_el(rv, "ResourceLink", cover_url)
        for sample_url in sample_urls:
            sr = add_el(cd, "SupportingResource")
            add_el(sr, "ResourceContentType", "15")  # Sample content
            add_el(sr, "ContentAudience", "00")
            add_el(sr, "ResourceMode", "03")  # Image
            rv = add_el(sr, "ResourceVersion")
            add_el(rv, "ResourceForm", "02")
            _, fmt_code = detect_image_format(sample_url)
            if fmt_code:
                rvf = add_el(rv, "ResourceVersionFeature")
                add_el(rvf, "ResourceVersionFeatureType", "01")
                add_el(rvf, "FeatureValue", fmt_code)
            add_el(rv, "ResourceLink", sample_url)

    # Block 4: PublishingDetail
    pd = add_el(prod, "PublishingDetail")
    imprint_name = (row.get("imprint") or config.get("imprint_name") or config["publisher_name"]).strip()
    imp = add_el(pd, "Imprint")
    add_el(imp, "ImprintName", imprint_name)

    pub = add_el(pd, "Publisher")
    add_el(pub, "PublishingRole", "01")
    add_el(pub, "PublisherName", config["publisher_name"])
    if config.get("website"):
        w = add_el(pub, "Website")
        add_el(w, "WebsiteRole", "01")
        add_el(w, "WebsiteLink", config["website"])
    book_url = (row.get("book_url") or "").strip()
    if book_url:
        bw = add_el(pub, "Website")
        add_el(bw, "WebsiteRole", "02")  # Publisher's website for a specified work
        add_el(bw, "WebsiteLink", book_url)

    if config.get("city_of_publication"):
        add_el(pd, "CityOfPublication", config["city_of_publication"])
    if config.get("country_of_publication"):
        add_el(pd, "CountryOfPublication", config["country_of_publication"])

    pub_status = (row.get("publishing_status") or "04").strip()
    add_el(pd, "PublishingStatus", pub_status)

    pub_date = (row.get("publication_date") or "").strip()
    dfmt = date_format_code(pub_date)
    if dfmt:
        pdt = add_el(pd, "PublishingDate")
        add_el(pdt, "PublishingDateRole", "01")
        add_el(pdt, "Date", pub_date, dateformat=dfmt)

    # Sales rights (ensure comprehensive global coverage per EDItEUR Sales Rights APPNOTE)
    sr_countries = (row.get("sales_rights_countries") or "").strip().upper()
    sr_country_list = " ".join(sr_countries.replace(",", " ").replace(";", " ").split())
    sr_el = add_el(pd, "SalesRights")
    add_el(sr_el, "SalesRightsType", config.get("default_sales_rights_type", "01"))
    terr = add_el(sr_el, "Territory")
    if sr_country_list and sr_country_list != "WORLD":
        add_el(terr, "CountriesIncluded", sr_country_list)
        sr_other = add_el(pd, "SalesRights")
        add_el(sr_other, "SalesRightsType", "03")  # Not for sale
        other_terr = add_el(sr_other, "Territory")
        add_el(other_terr, "RegionsIncluded", "WORLD")
        add_el(other_terr, "CountriesExcluded", sr_country_list)
    else:
        add_el(terr, "RegionsIncluded", config.get("default_sales_rights_regions", "WORLD"))

    # Block 6: ProductSupply
    ps = add_el(prod, "ProductSupply")
    mkt = add_el(ps, "Market")
    mterr = add_el(mkt, "Territory")
    if sr_country_list and sr_country_list != "WORLD":
        add_el(mterr, "CountriesIncluded", sr_country_list)
    else:
        add_el(mterr, "RegionsIncluded", config.get("default_market_territory_regions", "WORLD"))

    if pub_status in VALID_MARKET_PUBLISHING_STATUS:
        mpd = add_el(ps, "MarketPublishingDetail")
        add_el(mpd, "MarketPublishingStatus", pub_status)

    sd = add_el(ps, "SupplyDetail")
    sup = add_el(sd, "Supplier")
    add_el(sup, "SupplierRole", config.get("supplier_role", "01"))
    if config.get("gln"):
        sid = add_el(sup, "SupplierIdentifier")
        add_el(sid, "SupplierIDType", "06")
        add_el(sid, "IDValue", config["gln"])
    if config.get("san"):
        sid = add_el(sup, "SupplierIdentifier")
        add_el(sid, "SupplierIDType", "07")
        add_el(sid, "IDValue", config["san"])
    add_el(sup, "SupplierName", config.get("supplier_name", config["publisher_name"]))
    if config.get("email"):
        add_el(sup, "EmailAddress", config["email"])
    if config.get("website"):
        w = add_el(sup, "Website")
        add_el(w, "WebsiteRole", "01")
        add_el(w, "WebsiteLink", config["website"])

    ret_code = (row.get("returnable") or config.get("default_returns_code") or "").strip().upper()
    if ret_code:
        rc = add_el(sd, "ReturnsConditions")
        add_el(rc, "ReturnsCodeType", config.get("default_returns_code_type", "02"))
        add_el(rc, "ReturnsCode", ret_code)

    avail = (row.get("product_availability") or "20").strip()
    add_el(sd, "ProductAvailability", avail)
    if row["product_form"].strip().upper() not in DIGITAL_PRODUCT_FORMS:
        add_el(sd, "PackQuantity", (row.get("pack_quantity") or "").strip() or UNKNOWN_PACK_QUANTITY)

    discount_raw = (row.get("wholesale_discount_pct") or config.get("default_wholesale_discount_pct") or "").strip()
    price_type = config.get("default_price_type", "01")

    def add_price(amount_str: str, currency: str, countries_incl: Optional[str] = None, exclude_countries: Optional[str] = None) -> None:
        pr = add_el(sd, "Price")
        add_el(pr, "PriceType", price_type)
        if discount_raw:
            disc = add_el(pr, "Discount")
            add_el(disc, "DiscountPercent", discount_raw)
        add_el(pr, "PriceStatus", "02")  # Confirmed
        add_el(pr, "PriceAmount", amount_str)
        add_el(pr, "CurrencyCode", currency)
        if countries_incl or exclude_countries:
            pterr = add_el(pr, "Territory")
            if countries_incl:
                add_el(pterr, "CountriesIncluded", countries_incl)
            else:
                add_el(pterr, "RegionsIncluded", "WORLD")
                if exclude_countries:
                    add_el(pterr, "CountriesExcluded", exclude_countries)

    cad_amt = validate_price(row.get("price_cad", ""))
    usd_amt = validate_price(row.get("price_usd", ""))
    eur_amt = validate_price(row.get("price_eur", ""))

    # Scope prices cleanly so retailers in each market see an unambiguous currency.
    if usd_amt or eur_amt:
        if cad_amt:
            excl = []
            if usd_amt:
                excl.extend(["US", "PR", "VI"])
            if eur_amt:
                excl.extend(["IT", "FR", "DE", "ES", "NL", "BE", "AT", "IE", "PT", "FI", "GR", "LU", "SI", "SK", "EE", "LV", "LT", "CY", "MT", "HR"])
            add_price(cad_amt, "CAD", countries_incl="CA")
            if usd_amt:
                add_price(usd_amt, "USD", countries_incl="US PR VI")
            if eur_amt:
                add_price(eur_amt, "EUR", countries_incl="AT BE CY DE EE ES FI FR GR HR IE IT LT LU LV MT NL PT SI SK")
            add_price(cad_amt, "CAD", exclude_countries=" ".join(sorted(set(["CA"] + excl))))
        elif usd_amt:
            add_price(usd_amt, "USD")
    elif cad_amt:
        add_price(cad_amt, "CAD")

    return prod


def build_onix_tree(
    rows: List[Dict[str, str]],
    config: Dict,
    release: str = "3.1",
    message_number: Optional[int] = None,
    sent_datetime: Optional[str] = None,
) -> Tuple[ET.ElementTree, BuildReport]:
    if release not in NAMESPACES:
        raise ValueError(f"Unsupported ONIX release '{release}'. Use '3.1' or '3.0'.")

    report = BuildReport()
    seen_isbns: Dict[str, str] = {}
    seen_refs: Dict[str, str] = {}

    root = ET.Element("ONIXMessage", {"release": release, "xmlns": NAMESPACES[release]})
    header = add_el(root, "Header")
    sender = add_el(header, "Sender")
    if config.get("gln"):
        sid = add_el(sender, "SenderIdentifier")
        add_el(sid, "SenderIDType", "06")
        add_el(sid, "IDValue", config["gln"])
    if config.get("san"):
        sid = add_el(sender, "SenderIdentifier")
        add_el(sid, "SenderIDType", "07")
        add_el(sid, "IDValue", config["san"])
    add_el(sender, "SenderName", config.get("sender_name", config["publisher_name"]))
    if config.get("contact_name"):
        add_el(sender, "ContactName", config["contact_name"])
    if config.get("email"):
        add_el(sender, "EmailAddress", config["email"])

    if message_number is not None:
        add_el(header, "MessageNumber", str(message_number))

    stamp = sent_datetime or dt.datetime.now(dt.timezone.utc).strftime("%Y%m%dT%H%M%SZ")
    add_el(header, "SentDateTime", stamp)
    add_el(header, "DefaultLanguageOfText", "eng")
    add_el(header, "DefaultPriceType", config.get("default_price_type", "01"))
    add_el(header, "DefaultCurrencyCode", config.get("default_currency", "CAD"))

    valid_rows: List[Dict[str, str]] = []
    for row in rows:
        include, row_issues = audit_row(row, seen_isbns, seen_refs)
        report.issues.extend(row_issues)
        if not include:
            report.skipped_count += 1
            continue
        if any(i.severity == "ERROR" for i in row_issues):
            continue
        valid_rows.append(row)

    for row in valid_rows:
        root.append(build_product_element(row, config, release))
        report.included_count += 1

    ET.indent(root, space="  ")
    return ET.ElementTree(root), report


def validate_with_xsd(xml_path: Path, release: str) -> Tuple[Optional[bool], List[str]]:
    xsd_path = SCHEMA_PATHS.get(release)
    if not xsd_path or not xsd_path.exists():
        return None, [f"XSD schema not found at {xsd_path}"]
    try:
        from lxml import etree  # type: ignore
    except ImportError:
        return None, ["lxml is not installed in this Python interpreter. Run using .venv\\Scripts\\python.exe for official XSD validation."]

    schema_doc = etree.parse(str(xsd_path))
    schema = etree.XMLSchema(schema_doc)
    doc = etree.parse(str(xml_path))
    is_valid = schema.validate(doc)
    errors = [f"Line {e.line}: {e.message}" for e in schema.error_log]
    return is_valid, errors


def validate_with_strict_xsd(xml_path: Path, release: str) -> Tuple[Optional[bool], List[str]]:
    xsd_path = STRICT_SCHEMA_PATHS.get(release)
    if not xsd_path or not xsd_path.exists():
        return None, [f"Strict XSD 1.1 schema not found at {xsd_path}"]
    try:
        import xmlschema  # type: ignore
    except ImportError:
        return None, ["xmlschema is not installed in this Python interpreter. Run using .venv\\Scripts\\python.exe for strict XSD 1.1 validation."]

    schema = xmlschema.XMLSchema11(str(xsd_path))
    errors: List[str] = []
    for err in schema.iter_errors(str(xml_path)):
        path_info = getattr(err, "path", "") or ""
        reason = getattr(err, "reason", None) or str(err).splitlines()[0]
        errors.append(f"{path_info}: {reason}" if path_info else reason)
        if len(errors) >= 20:
            break
    return len(errors) == 0, errors


def write_wholesale_sheet(rows: List[Dict[str, str]], config: Dict, out_path: Path) -> None:
    lines = [
        f"# {config['publisher_name']} — Wholesale & Manual PO Info Sheet",
        "",
        "For independent bookstores (including Canadian **BookManager** stores) ordering directly without EDI/Pubnet.",
        "",
        f"- **Publisher / Supplier:** {config['publisher_name']}",
        f"- **Orders Email:** {config['email']}",
        f"- **Website:** {config['website']}",
        f"- **Location:** {config.get('city_of_publication', 'Toronto')}, {config.get('country_of_publication', 'CA')}",
        f"- **Returns Policy:** {'Non-returnable' if config.get('default_returns_code', 'N') == 'N' else config.get('default_returns_code')}",
        f"- **Standard Trade Discount:** {config['default_wholesale_discount_pct'] + '%' if config.get('default_wholesale_discount_pct') else 'TODO — set in publisher.json'}",
        f"- **SAN / GLN:** {config.get('san') or 'Not assigned yet'} / {config.get('gln') or 'Not assigned yet'}",
        "",
        "## Catalog",
        "",
        "| ISBN-13 | Title | Creator(s) | Format | Pages | List (CAD) | Status |",
        "| :--- | :--- | :--- | :--- | :---: | :---: | :--- |",
    ]
    for row in rows:
        isbn = (row.get("isbn13") or "Pending ISBN").strip()
        title = (row.get("title") or "").strip()
        contribs = parse_contributors(row.get("contributors", ""))
        creator = ", ".join(f"{c['names_before']} {c['key_names']}".strip() for c in contribs) or (row.get("contributor_statement") or "Various")
        pform = {"BB": "Hardcover", "BC": "Paperback"}.get((row.get("product_form") or "").upper(), row.get("product_form", ""))
        pages = (row.get("pages") or "—").strip()
        price = f"${validate_price(row.get('price_cad', ''))}" if validate_price(row.get("price_cad", "")) else "—"
        status_map = {"04": "Active", "07": "Out of print / Sold out", "02": "Forthcoming", "08": "Inactive"}
        status = status_map.get((row.get("publishing_status") or "04").strip(), row.get("publishing_status", ""))
        lines.append(f"| `{isbn}` | {title} | {creator} | {pform} | {pages} | {price} | {status} |")
    lines.append("")
    lines.append("To order, email a PO (PDF or ISBN list + quantities + shipping address) to the orders email above.")
    lines.append("")
    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_text("\n".join(lines), encoding="utf-8")


def print_report(report: BuildReport, xml_path: Optional[Path] = None, release: Optional[str] = None) -> None:
    if xml_path:
        print(f"Wrote: {xml_path}")
    print(f"Records included: {report.included_count} | skipped: {report.skipped_count}")
    if report.xsd_valid is True:
        print(f"Official EDItEUR ONIX {release} Issue 75 XSD validation: PASS")
    elif report.xsd_valid is False:
        print(f"Official EDItEUR ONIX {release} Issue 75 XSD validation: FAIL")
        for err in report.xsd_errors:
            print(f"  [XSD] {err}")
    elif report.xsd_errors:
        print(f"XSD validation skipped: {report.xsd_errors[0]}")

    if report.strict_xsd_valid is True:
        print(f"Strict XSD 1.1 validation: PASS")
    elif report.strict_xsd_valid is False:
        print(f"Strict XSD 1.1 validation: FAIL")
        for err in report.strict_xsd_errors:
            print(f"  [STRICT] {err}")
    elif report.strict_xsd_errors:
        print(f"Strict XSD 1.1 validation skipped: {report.strict_xsd_errors[0]}")

    if report.errors:
        print(f"\nErrors ({len(report.errors)}):")
        for i in report.errors:
            print(f"  [ERROR] {i.record} :: {i.field} -> {i.message}")
    if report.warnings:
        print(f"\nWarnings / TODOs ({len(report.warnings)}):")
        for i in report.warnings:
            print(f"  [WARN]  {i.record} :: {i.field} -> {i.message}")


def fetch_covers(rows: List[Dict[str, str]], out_dir: Path) -> int:
    try:
        from PIL import Image  # type: ignore
    except ImportError:
        print("ERROR: Pillow is not installed in this Python interpreter. Run using .venv\\Scripts\\python.exe.", file=sys.stderr)
        return 1

    out_dir.mkdir(parents=True, exist_ok=True)
    saved = 0
    errors = 0
    for row in rows:
        if not parse_bool(row.get("include_in_feed", "true")):
            continue
        isbn = normalize_isbn13(row.get("isbn13", ""))
        cover_url = (row.get("cover_image_url") or "").strip()
        title = (row.get("title") or isbn or "<untitled>").strip()
        if not isbn or not is_valid_isbn13(isbn):
            print(f"SKIP: {title} (missing or invalid ISBN-13)")
            continue
        if not cover_url:
            print(f"SKIP: {title} ({isbn}) — missing cover_image_url")
            continue
        try:
            req = urllib.request.Request(cover_url, headers={"User-Agent": "Mozilla/5.0"})
            with urllib.request.urlopen(req, timeout=30) as resp:
                raw = resp.read()
            with Image.open(io.BytesIO(raw)) as img:
                if img.mode in ("RGBA", "LA") or (img.mode == "P" and "transparency" in img.info):
                    rgba = img.convert("RGBA")
                    bg = Image.new("RGB", rgba.size, (255, 255, 255))
                    bg.paste(rgba, mask=rgba.split()[3])
                    rgb = bg
                else:
                    rgb = img.convert("RGB")
                rgb.thumbnail((MAX_COVER_PX, MAX_COVER_PX))  # only ever shrinks
                dest = out_dir / f"{isbn}.jpg"
                rgb.save(dest, format="JPEG", quality=92, optimize=True)
                w, h = rgb.size
            size_kb = dest.stat().st_size / 1024.0
            print(f"SAVED: {dest.name} | {w}x{h} px | {size_kb:.1f} KB | {title}")
            saved += 1
        except Exception as exc:
            print(f"ERROR: {title} ({isbn}) -> {exc}", file=sys.stderr)
            errors += 1

    print(f"\nCovers saved: {saved} | errors: {errors} -> {out_dir}")
    return 1 if errors else 0


def main(argv: Optional[List[str]] = None) -> int:
    parser = argparse.ArgumentParser(description="Lyricalmyrical Books ONIX 3.1 / 3.0 Generator & Validator")
    sub = parser.add_subparsers(dest="cmd", required=True)

    p_build = sub.add_parser("build", help="Generate ONIX XML from catalog.csv and validate it")
    p_build.add_argument("--config", type=Path, default=DEFAULT_CONFIG)
    p_build.add_argument("--csv", type=Path, default=DEFAULT_CSV)
    p_build.add_argument("--out", type=Path, default=None)
    p_build.add_argument("--release", choices=["3.1", "3.0"], default="3.1")
    p_build.add_argument("--message-number", type=int, default=None)
    p_build.add_argument("--strict", action="store_true", help="Exit non-zero if there are any warnings")
    p_build.add_argument("--bump-message-number", action="store_true", help="Increment last_message_number in publisher.json")

    p_val = sub.add_parser("validate", help="Validate an existing ONIX XML file against EDItEUR XSD")
    p_val.add_argument("xml_file", type=Path)
    p_val.add_argument("--release", choices=["3.1", "3.0"], default="3.1")

    p_chk = sub.add_parser("check-csv", help="Audit catalog.csv without writing XML")
    p_chk.add_argument("--csv", type=Path, default=DEFAULT_CSV)

    p_po = sub.add_parser("po-sheet", help="Generate wholesale/manual PO markdown sheet for bookstores")
    p_po.add_argument("--config", type=Path, default=DEFAULT_CONFIG)
    p_po.add_argument("--csv", type=Path, default=DEFAULT_CSV)
    p_po.add_argument("--out", type=Path, default=DEFAULT_OUT_DIR / "wholesale_sheet.md")

    p_cov = sub.add_parser("fetch-covers", help="Download and convert cover images to ISBN-named JPEGs")
    p_cov.add_argument("--csv", type=Path, default=DEFAULT_CSV)
    p_cov.add_argument("--out-dir", type=Path, default=DEFAULT_COVERS_DIR)

    args = parser.parse_args(argv)

    if args.cmd == "validate":
        valid, errs = validate_with_xsd(args.xml_file, args.release)
        strict_valid, strict_errs = validate_with_strict_xsd(args.xml_file, args.release)
        if valid is True:
            print(f"PASS: {args.xml_file} conforms to EDItEUR ONIX {args.release} Issue 75 XSD.")
        elif valid is False:
            print(f"FAIL: {args.xml_file} failed EDItEUR ONIX {args.release} Issue 75 XSD:")
            for e in errs:
                print(f"  [XSD] {e}")
        else:
            print(f"SKIPPED (classic XSD): {errs[0]}")

        if strict_valid is True:
            print(f"PASS: {args.xml_file} conforms to EDItEUR ONIX {args.release} Issue 75 Strict XSD 1.1.")
        elif strict_valid is False:
            print(f"FAIL: {args.xml_file} failed EDItEUR ONIX {args.release} Issue 75 Strict XSD 1.1:")
            for e in strict_errs:
                print(f"  [STRICT] {e}")
        else:
            print(f"SKIPPED (strict XSD 1.1): {strict_errs[0]}")

        if valid is False or strict_valid is False:
            return 1
        if valid is None and strict_valid is None:
            return 2
        return 0

    if args.cmd == "check-csv":
        rows = load_catalog(args.csv)
        seen_isbns: Dict[str, str] = {}
        seen_refs: Dict[str, str] = {}
        rep = BuildReport()
        for row in rows:
            inc, issues = audit_row(row, seen_isbns, seen_refs)
            rep.issues.extend(issues)
            if inc:
                rep.included_count += 1
            else:
                rep.skipped_count += 1
        print_report(rep)
        return 1 if rep.errors else 0

    if args.cmd == "po-sheet":
        config = load_config(args.config)
        rows = load_catalog(args.csv)
        write_wholesale_sheet(rows, config, args.out)
        print(f"Wrote wholesale info sheet: {args.out}")
        return 0

    if args.cmd == "fetch-covers":
        rows = load_catalog(args.csv)
        return fetch_covers(rows, args.out_dir)

    # build
    config = load_config(args.config)
    rows = load_catalog(args.csv)
    msg_num = args.message_number
    if msg_num is None:
        last_num = int(config.get("last_message_number", 0))
        msg_num = last_num + 1 if args.bump_message_number else max(1, last_num)

    tree, report = build_onix_tree(rows, config, release=args.release, message_number=msg_num)
    if report.errors:
        print_report(report, release=args.release)
        print("\nAborted writing XML because of data errors above.")
        return 1

    out_path = args.out or (DEFAULT_OUT_DIR / f"lyricalmyrical_onix_{args.release}.xml")
    out_path.parent.mkdir(parents=True, exist_ok=True)
    tree.write(out_path, encoding="UTF-8", xml_declaration=True)

    xsd_valid, xsd_errs = validate_with_xsd(out_path, args.release)
    report.xsd_valid = xsd_valid
    report.xsd_errors = xsd_errs

    strict_valid, strict_errs = validate_with_strict_xsd(out_path, args.release)
    report.strict_xsd_valid = strict_valid
    report.strict_xsd_errors = strict_errs

    if args.bump_message_number and xsd_valid is not False and strict_valid is not False:
        config["last_message_number"] = msg_num
        args.config.write_text(json.dumps(config, indent=2) + "\n", encoding="utf-8")

    print_report(report, xml_path=out_path, release=args.release)
    if xsd_valid is False or strict_valid is False:
        return 1
    if args.strict and report.warnings:
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
