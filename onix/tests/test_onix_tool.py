import tempfile
import unittest
import xml.etree.ElementTree as ET
from pathlib import Path

import onix_tool


class OnixToolTests(unittest.TestCase):
    def setUp(self):
        self.config = onix_tool.load_config(onix_tool.DEFAULT_CONFIG)
        self.rows = onix_tool.load_catalog(onix_tool.DEFAULT_CSV)

    def test_isbn13_validation(self):
        self.assertTrue(onix_tool.is_valid_isbn13("978-1-0691011-5-0"))
        self.assertTrue(onix_tool.is_valid_isbn13("9781069101174"))
        self.assertFalse(onix_tool.is_valid_isbn13("9781069101175"))  # bad check digit
        self.assertFalse(onix_tool.is_valid_isbn13("1234567890123"))  # bad prefix
        self.assertFalse(onix_tool.is_valid_isbn13("97810691011"))    # wrong length

    def test_catalog_builds_valid_onix_3_1_and_3_0(self):
        for release in ("3.1", "3.0"):
            with self.subTest(release=release):
                tree, report = onix_tool.build_onix_tree(
                    self.rows,
                    self.config,
                    release=release,
                    message_number=1,
                    sent_datetime="20261221T180000Z",
                )
                self.assertEqual(report.errors, [], f"Unexpected data errors: {report.errors}")
                self.assertEqual(report.included_count, 8)
                self.assertEqual(report.skipped_count, 1)  # INJURED? Zine pending ISBN

                with tempfile.TemporaryDirectory() as tmp:
                    out_xml = Path(tmp) / f"feed_{release}.xml"
                    tree.write(out_xml, encoding="UTF-8", xml_declaration=True)
                    valid, errs = onix_tool.validate_with_xsd(out_xml, release)
                    self.assertTrue(valid, f"ONIX {release} classic XSD validation failed: {errs}")
                    strict_valid, strict_errs = onix_tool.validate_with_strict_xsd(out_xml, release)
                    self.assertTrue(strict_valid, f"ONIX {release} strict XSD 1.1 validation failed: {strict_errs}")

    def test_best_practice_elements(self):
        hound = next(r for r in self.rows if r["isbn13"] == "9781069101150")
        restricted_row = dict(hound, sales_rights_countries="CA US")
        tree, report = onix_tool.build_onix_tree(
            [restricted_row],
            self.config,
            release="3.1",
            message_number=1,
            sent_datetime="20261221T180000Z",
        )
        self.assertEqual(report.errors, [])
        ns = {"o": onix_tool.NAMESPACES["3.1"]}
        # Round-trip through XML so ElementTree assigns the default namespace to all children.
        root = ET.fromstring(ET.tostring(tree.getroot(), encoding="utf-8"))
        prod = root.find("o:Product", ns)
        self.assertIsNotNone(prod)

        # Dual metric + US customary Measure units
        measures = [
            (
                m.findtext("o:MeasureType", "", ns),
                m.findtext("o:Measurement", "", ns),
                m.findtext("o:MeasureUnitCode", "", ns),
            )
            for m in prod.findall("o:DescriptiveDetail/o:Measure", ns)
        ]
        self.assertIn(("01", "229", "mm"), measures)
        self.assertIn(("01", "9.02", "in"), measures)
        self.assertIn(("02", "178", "mm"), measures)
        self.assertIn(("02", "7.01", "in"), measures)

        contributor = prod.find("o:DescriptiveDetail/o:Contributor", ns)
        self.assertEqual(contributor.findtext("o:PersonName", "", ns), "Ian Willms")
        self.assertEqual(contributor.findtext("o:PersonNameInverted", "", ns), "Willms, Ian")

        # ContributorPlace (08 + CA) for Ian Willms
        cp = prod.find("o:DescriptiveDetail/o:Contributor/o:ContributorPlace", ns)
        self.assertIsNotNone(cp)
        self.assertEqual(cp.findtext("o:ContributorPlaceRelator", "", ns), "08")
        self.assertEqual(cp.findtext("o:CountryCode", "", ns), "CA")

        # Complementary SalesRights (03 WORLD minus CA US)
        srs = prod.findall("o:PublishingDetail/o:SalesRights", ns)
        self.assertEqual(len(srs), 2)
        self.assertEqual(srs[0].findtext("o:SalesRightsType", "", ns), "01")
        self.assertEqual(srs[0].findtext("o:Territory/o:CountriesIncluded", "", ns), "CA US")
        self.assertEqual(srs[1].findtext("o:SalesRightsType", "", ns), "03")
        self.assertEqual(srs[1].findtext("o:Territory/o:RegionsIncluded", "", ns), "WORLD")
        self.assertEqual(srs[1].findtext("o:Territory/o:CountriesExcluded", "", ns), "CA US")

        # MarketPublishingDetail + PriceStatus 02
        mp_status = prod.findtext("o:ProductSupply/o:MarketPublishingDetail/o:MarketPublishingStatus", "", ns)
        self.assertEqual(mp_status, "04")
        price_status = prod.findtext("o:ProductSupply/o:SupplyDetail/o:Price/o:PriceStatus", "", ns)
        self.assertEqual(price_status, "02")

        # Publisher WebsiteRole 02 (book webpage) + GitHub Pages JPEG cover (D502)
        pub_websites = {
            w.findtext("o:WebsiteRole", "", ns): w.findtext("o:WebsiteLink", "", ns)
            for w in prod.findall("o:PublishingDetail/o:Publisher/o:Website", ns)
        }
        self.assertEqual(pub_websites.get("02"), "https://lyricalmyricalbooks.com/books/the-hound")
        cover_rv = prod.find("o:CollateralDetail/o:SupportingResource/o:ResourceVersion", ns)
        self.assertIsNotNone(cover_rv)
        self.assertEqual(
            cover_rv.findtext("o:ResourceVersionFeature/o:FeatureValue", "", ns),
            "D502",
        )
        self.assertEqual(
            cover_rv.findtext("o:ResourceLink", "", ns),
            "https://lyricalmyricalbooks.github.io/lyrical-inventory/onix/covers/9781069101150.jpg",
        )

    def _products(self, rows, release="3.0"):
        tree, report = onix_tool.build_onix_tree(rows, self.config, release=release, message_number=1)
        self.assertEqual(report.errors, [])
        root = ET.fromstring(ET.tostring(tree.getroot(), encoding="utf-8"))
        ns = {"o": onix_tool.NAMESPACES[release]}
        return {p.findtext("o:RecordReference", "", ns).rsplit(".", 1)[-1]: p for p in root.findall("o:Product", ns)}, ns

    def test_titles_never_use_deprecated_title_text(self):
        for release in ("3.1", "3.0"):
            products, ns = self._products(self.rows, release)
            for ref, prod in products.items():
                with self.subTest(release=release, book=ref):
                    te = prod.find("o:DescriptiveDetail/o:TitleDetail/o:TitleElement", ns)
                    self.assertIsNone(te.find("o:TitleText", ns))
                    self.assertTrue(te.findtext("o:TitleWithoutPrefix", "", ns))
                    self.assertNotEqual(te.find("o:TitlePrefix", ns) is None, te.find("o:NoPrefix", ns) is None)
        te = products["un-fantastico-altrove"].find("o:DescriptiveDetail/o:TitleDetail/o:TitleElement", ns)
        self.assertEqual(te.findtext("o:TitlePrefix", "", ns), "Un")
        self.assertEqual(te.findtext("o:TitleWithoutPrefix", "", ns), "Fantastico Altrove")

    def test_pack_quantity(self):
        path = "o:ProductSupply/o:SupplyDetail/o:PackQuantity"
        products, ns = self._products(self.rows)
        self.assertEqual([p.findtext(path, "", ns) for p in products.values()], ["1"] * 8)

        products, ns = self._products([dict(self.rows[0], pack_quantity="24")])
        self.assertEqual(products["content-unaware"].findtext(path, "", ns), "24")

        products, ns = self._products([dict(self.rows[0], product_form="EB")])
        self.assertIsNone(products["content-unaware"].find(path, ns))

        for bad in ("0", "-3", "a box"):
            _, report = onix_tool.build_onix_tree([dict(self.rows[0], pack_quantity=bad)], self.config, release="3.0")
            self.assertIn("pack_quantity", [e.field for e in report.errors])

    def test_cover_files_fit_trade_size_limits(self):
        from PIL import Image

        covers = sorted(onix_tool.DEFAULT_COVERS_DIR.glob("*.jpg"))
        self.assertTrue(covers)
        for path in covers:
            with self.subTest(cover=path.name), Image.open(path) as img:
                self.assertGreaterEqual(min(img.size), 500)
                self.assertLessEqual(max(img.size), onix_tool.MAX_COVER_PX)

    def test_rejects_bad_isbn_and_duplicates(self):
        bad_rows = [
            dict(self.rows[0], isbn13="9781069101100"),
            dict(self.rows[1], isbn13="9781069101112"),
            dict(self.rows[2], isbn13="9781069101112"),
        ]
        _, report = onix_tool.build_onix_tree(bad_rows, self.config, release="3.1", message_number=1)
        fields = [e.field for e in report.errors]
        self.assertIn("isbn13", fields)
        self.assertGreaterEqual(len(report.errors), 2)

    def test_flags_overlong_short_description_and_webp_cover(self):
        row = dict(
            self.rows[0],
            isbn13="9781069101150",
            short_description="x" * 355,
            cover_image_url="https://example.com/cover.webp",
        )
        _, report = onix_tool.build_onix_tree([row], self.config, release="3.1", message_number=1)
        self.assertTrue(any(e.field == "short_description" for e in report.errors))
        self.assertTrue(any(w.field == "cover_image_url" and "WebP" in w.message for w in report.warnings))

    def test_sold_out_status_consistency_error(self):
        row = dict(self.rows[0], publishing_status="07", product_availability="21")
        _, report = onix_tool.build_onix_tree([row], self.config, release="3.1", message_number=1)
        self.assertTrue(any(e.field == "product_availability" for e in report.errors))


if __name__ == "__main__":
    unittest.main()
