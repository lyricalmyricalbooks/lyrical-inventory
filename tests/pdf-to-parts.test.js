import { describe, expect, it, vi } from 'vitest';
import { expandPdfPartsForModel, isGoogleGeminiVertexModel } from '../src/lib/pdf-to-parts.js';

function makeFakePdfJs({ pages = [], destroy = vi.fn(async () => {}) } = {}) {
  const doc = {
    numPages: pages.length,
    getPage: vi.fn(async (num) => {
      const p = pages[num - 1] || {};
      return {
        getTextContent: vi.fn(async () => ({ items: p.textItems || [] })),
        getViewport: vi.fn(({ scale }) => ({
          width: (p.width || 600) * scale,
          height: (p.height || 800) * scale,
        })),
        render: vi.fn(() => ({ promise: Promise.resolve() })),
        cleanup: vi.fn(),
        __pageNum: num,
      };
    }),
    destroy,
  };
  return {
    lib: {
      getDocument: vi.fn(() => ({ promise: Promise.resolve(doc) })),
    },
    doc,
  };
}

describe('pdf-to-parts', () => {
  it('recognizes Google Gemini Vertex models accurately', () => {
    expect(isGoogleGeminiVertexModel('gemini-2.5-flash')).toBe(true);
    expect(isGoogleGeminiVertexModel('google/gemini-2.5-flash-lite')).toBe(true);
    expect(isGoogleGeminiVertexModel('deepseek-ai/deepseek-v4.1-flash-maas')).toBe(false);
    expect(isGoogleGeminiVertexModel('')).toBe(false);
  });

  it('passes non-PDF parts through untouched without loading pdf.js', async () => {
    const loadPdfJs = vi.fn();
    const parts = [
      { text: 'Read receipt' },
      { inlineData: { mimeType: 'image/jpeg', data: 'QUJD' } },
    ];
    const out = await expandPdfPartsForModel(parts, {
      model: 'deepseek-ai/deepseek-v4.1-flash-maas',
      loadPdfJs,
    });
    expect(out).toBe(parts);
    expect(loadPdfJs).not.toHaveBeenCalled();
  });

  it('passes PDF parts through untouched for Gemini models without loading pdf.js', async () => {
    const loadPdfJs = vi.fn();
    const parts = [
      { text: 'Read PDF' },
      { inlineData: { mimeType: 'application/pdf', data: 'JVBERi0x' } },
    ];
    expect(await expandPdfPartsForModel(parts, { model: 'gemini-2.5-flash', loadPdfJs })).toBe(parts);
    expect(await expandPdfPartsForModel(parts, { model: 'google/gemini-2.5-flash', loadPdfJs })).toBe(parts);
    expect(loadPdfJs).not.toHaveBeenCalled();
  });

  it('converts inlineData and inline_data PDFs into text + JPEG parts for DeepSeek and drops raw PDFs', async () => {
    const fake1 = makeFakePdfJs({
      pages: [
        { textItems: [{ str: 'Canada', hasEOL: false }, { str: 'Post', hasEOL: true }, { str: 'Total $12.50', hasEOL: true }] },
        { textItems: [{ str: 'Page 2 footer', hasEOL: true }] },
      ],
    });
    const loadPdfJs = vi.fn(async () => fake1.lib);
    const renderPage = vi.fn(async (page) => `JPEG_PAGE_${page.__pageNum}`);

    const parts = [
      { text: 'Extract receipt' },
      { inlineData: { mimeType: 'application/pdf', data: 'JVBERi0x' } },
      { inline_data: { mime_type: 'application/pdf', data: 'JVBERi0y' } },
    ];

    const out = await expandPdfPartsForModel(parts, {
      model: 'deepseek-ai/deepseek-v4.1-flash-maas',
      loadPdfJs,
      renderPage,
    });

    expect(loadPdfJs).toHaveBeenCalledTimes(1);
    expect(fake1.doc.destroy).toHaveBeenCalledTimes(2);
    expect(out.some((p) => (p?.inlineData?.mimeType || p?.inline_data?.mime_type) === 'application/pdf')).toBe(false);
    expect(out[0]).toEqual({ text: 'Extract receipt' });
    expect(out[1]).toEqual({
      text: '[PDF attachment text — 2 of 2 page(s)]\nCanada Post\nTotal $12.50\n\nPage 2 footer',
    });
    expect(out[2]).toEqual({ inlineData: { mimeType: 'image/jpeg', data: 'JPEG_PAGE_1' } });
    expect(out[3]).toEqual({ inlineData: { mimeType: 'image/jpeg', data: 'JPEG_PAGE_2' } });
    expect(out[4].text).toContain('[PDF attachment text — 2 of 2 page(s)]');
    expect(out[5]).toEqual({ inlineData: { mimeType: 'image/jpeg', data: 'JPEG_PAGE_1' } });
    expect(out[6]).toEqual({ inlineData: { mimeType: 'image/jpeg', data: 'JPEG_PAGE_2' } });
  });

  it('enforces maxPages and maxImageChars budgets and destroys the document', async () => {
    const fake = makeFakePdfJs({
      pages: [
        { textItems: [{ str: 'P1', hasEOL: true }] },
        { textItems: [{ str: 'P2', hasEOL: true }] },
        { textItems: [{ str: 'P3', hasEOL: true }] },
      ],
    });
    const renderPage = vi.fn(async () => 'A'.repeat(60));
    const parts = [{ inlineData: { mimeType: 'application/pdf', data: 'JVBERi0x' } }];

    const out = await expandPdfPartsForModel(parts, {
      model: 'deepseek-ai/deepseek-v4.1-flash-maas',
      loadPdfJs: async () => fake.lib,
      renderPage,
      maxPages: 2,
      maxImageChars: 100,
    });

    expect(fake.doc.getPage).toHaveBeenCalledTimes(2);
    expect(fake.doc.destroy).toHaveBeenCalledTimes(1);
    expect(out).toEqual([
      { text: '[PDF attachment text — 2 of 3 page(s)]\nP1\n\nP2' },
      { inlineData: { mimeType: 'image/jpeg', data: 'A'.repeat(60) } },
    ]);
  });

  it('falls back to keeping the original PDF part when pdf.js fails to load or parse fails', async () => {
    const pdfPart = { inlineData: { mimeType: 'application/pdf', data: 'JVBERi0x' } };
    const parts = [{ text: 'Extract' }, pdfPart];

    const outLoadFail = await expandPdfPartsForModel(parts, {
      model: 'deepseek-ai/deepseek-v4.1-flash-maas',
      loadPdfJs: async () => { throw new Error('offline'); },
    });
    expect(outLoadFail).toBe(parts);

    const outParseFail = await expandPdfPartsForModel(parts, {
      model: 'deepseek-ai/deepseek-v4.1-flash-maas',
      loadPdfJs: async () => ({
        getDocument: () => ({ promise: Promise.reject(new Error('corrupt PDF')) }),
      }),
    });
    expect(outParseFail).toEqual(parts);
  });
});
