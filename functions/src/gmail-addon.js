import { getStorage } from 'firebase-admin/storage';
import crypto from 'node:crypto';
import { STORAGE_BUCKET, formatLocalDay } from './config.js';
import { writeEmailReceiptInbox } from './store.js';

const ADDON_CATEGORIES = [
  'Software & Subscriptions', 'Marketing & Advertising', 'Printing & Production',
  'Editorial & Proofreading', 'Illustration & Photography', 'Rights & Permissions',
  'ISBN, Barcodes & Cataloging', 'Shipping & Postage', 'Warehousing & Fulfillment',
  'Packaging Materials', 'Office Supplies', 'Home Office', 'Travel',
  'Professional Services', 'Sales Processing Fees',
  'Books, Research & Reference', 'Events & Exhibitions', 'Other',
];

// What an email's attachment may be filed as. The type comes from this list,
// never from the caller, so a web page can't be stored as "receipt.pdf".
const RECEIPT_TYPES = { pdf: 'application/pdf', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp' };
const MAX_ATTACHMENTS = 10;
const MAX_ATTACHMENT_BYTES = 15 * 1024 * 1024;

/** The name, type and bytes to store, or null when it isn't a receipt file. */
export function receiptAttachment(att) {
  const name = String(att?.name || 'receipt.pdf').replace(/[^\p{L}\p{N}._ -]/gu, '_').replace(/^\.+/, '').slice(-120);
  const said = String(att?.mimeType || '').toLowerCase();
  const contentType = RECEIPT_TYPES[name.split('.').pop().toLowerCase()]
    || (Object.values(RECEIPT_TYPES).includes(said) ? said : '');
  if (!contentType || typeof att?.base64 !== 'string' || att.base64.length > MAX_ATTACHMENT_BYTES * 1.4) return null;
  const bytes = Buffer.from(att.base64, 'base64');
  return bytes.length && bytes.length <= MAX_ATTACHMENT_BYTES ? { name, contentType, bytes } : null;
}

function cardResponse(headerTitle, widgets) {
  return {
    action: {
      navigations: [
        {
          pushCard: {
            header: { title: headerTitle },
            sections: [{ widgets }],
          },
        },
      ],
    },
  };
}

function notifyCard(text) {
  return {
    renderActions: {
      action: {
        notification: { text },
      },
    },
  };
}

/**
 * HTTP Google Workspace Add-on handler (replaces apps-script/GmailAddon.gs).
 * Returns Card JSON for Gmail homepage, message-open, and "Send to Inventory" submit actions.
 * Uploads PDF/image attachments to `receipts/email-imports/<msgId>/<name>` matching storage.rules.
 */
export async function handleGmailAddonEvent(event = {}, deps = {}) {
  const action = String(event?.commonEventObject?.parameters?.addonAction || '');
  const messageId = String(
    event?.gmail?.messageId ||
    event?.commonEventObject?.parameters?.messageId ||
    '',
  ).trim().replace(/[^A-Za-z0-9:_-]/g, '').slice(0, 128);

  if (action === 'submit') {
    const form = event?.commonEventObject?.formInputs || {};
    const val = (k) => String(form[k]?.stringInputs?.value?.[0] || '').trim();
    const amount = parseFloat(val('amount').replace(/[^0-9.-]/g, '')) || 0;
    const currency = val('currency').toUpperCase().slice(0, 3);
    if (!amount) return notifyCard('Enter an amount before sending.');
    if (!/^[A-Z]{3}$/.test(currency)) return notifyCard('Enter the currency (for example CAD or USD) before sending.');
    const category = ADDON_CATEGORIES.includes(val('category')) ? val('category') : 'Other';
    const rawDate = val('date');
    const date = /^\d{4}-\d{2}-\d{2}$/.test(rawDate) ? rawDate : formatLocalDay(new Date());

    const draft = {
      vendor: val('vendor'),
      description: val('vendor') || 'Email receipt',
      amount,
      currency,
      date,
      reference: '',
      category,
      sourceSnippet: '',
      confidence: 1,
      gmailMessageId: messageId,
      source: 'gmail-addon',
    };

    // Best-effort attachment archival via Storage bucket if configured
    if (Array.isArray(event?.attachments) && event.attachments.length && deps.uploadAttachment !== false) {
      const urls = [];
      const bucket = deps.storageBucket || getStorage().bucket(STORAGE_BUCKET);
      for (const att of event.attachments.slice(0, MAX_ATTACHMENTS)) {
        try {
          const file = receiptAttachment(att);
          if (!file) continue;
          const objectPath = `receipts/email-imports/${messageId || crypto.randomUUID()}/${file.name}`;
          const token = crypto.randomUUID();
          await bucket.file(objectPath).save(file.bytes, {
            contentType: file.contentType,
            metadata: { metadata: { firebaseStorageDownloadTokens: token } },
          });
          urls.push(
            `https://firebasestorage.googleapis.com/v0/b/${STORAGE_BUCKET}/o/${encodeURIComponent(objectPath)}?alt=media&token=${token}`,
          );
        } catch { /* keep draft even if file upload fails */ }
      }
      if (urls.length) {
        draft.receipt = urls[0];
        draft.receiptUrls = urls;
      }
    }

    await writeEmailReceiptInbox(draft, { db: deps.db });
    return notifyCard('✓ Sent to Lyricalmyrical Inventory — review it in the app.');
  }

  if (!messageId) {
    return cardResponse('Lyricalmyrical Inventory', [
      {
        textParagraph: {
          text: 'Open a <b>receipt</b> or <b>invoice</b> email, then use this panel to send it straight into Lyricalmyrical Inventory as a draft expense.',
        },
      },
    ]);
  }

  const endpointUrl = String(deps.endpointUrl || '');
  return cardResponse('Send to Lyricalmyrical Inventory', [
    { textInput: { name: 'vendor', label: 'Vendor' } },
    { textInput: { name: 'amount', label: 'Amount' } },
    { textInput: { name: 'currency', label: 'Currency (CAD, USD, EUR...)' } },
    { textInput: { name: 'date', label: 'Date (YYYY-MM-DD)', value: formatLocalDay(new Date()) } },
    {
      selectionInput: {
        name: 'category',
        label: 'Category',
        type: 'DROPDOWN',
        items: ADDON_CATEGORIES.map((c) => ({ text: c, value: c, selected: c === 'Other' })),
      },
    },
    {
      buttonList: {
        buttons: [
          {
            text: 'Send to Lyricalmyrical Inventory',
            color: { red: 0.06, green: 0.06, blue: 0.05 },
            onClick: {
              action: {
                function: endpointUrl,
                parameters: [
                  { key: 'addonAction', value: 'submit' },
                  { key: 'messageId', value: messageId },
                ],
              },
            },
          },
        ],
      },
    },
  ]);
}
