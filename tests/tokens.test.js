import { describe, it, expect } from 'vitest';
import {
  stripRootBlocks, scanCss, scanAll, countByRule,
  loadBaseline, findRegressions, RULES,
} from '../scripts/check-tokens.mjs';

describe('stripRootBlocks', () => {
  it('blanks :root declarations so token definitions are not counted as drift', () => {
    const css = ':root{--gold:#c8913a;}\n.x{color:#ff0000;}';
    const out = stripRootBlocks(css);
    expect(out).not.toContain('#c8913a');
    expect(out).toContain('#ff0000');
  });

  it('preserves line numbering so reported lines stay accurate', () => {
    const css = ':root{\n  --a:#111;\n  --b:#222;\n}\n.x{color:#333;}';
    expect(stripRootBlocks(css).split('\n')).toHaveLength(css.split('\n').length);
    expect(scanCss(css, 'f.css').find((f) => f.sample === '#333').line).toBe(5);
  });

  it('handles the reduced-motion :root override block', () => {
    const css = '@media (prefers-reduced-motion: reduce){:root{--dur-base:1ms;}}\n.x{color:#abc;}';
    const found = scanCss(css, 'f.css');
    expect(found.map((f) => f.sample)).toEqual(['#abc']);
  });

  it('treats qualified :root selectors as token definitions too', () => {
    const css = ':root[data-theme="dark"]{--gold:#dda548;}\n.x{color:#abc;}';
    expect(scanCss(css, 'f.css').map((f) => f.sample)).toEqual(['#abc']);
  });

  it('treats the follow-the-OS :root:not() block as definitions', () => {
    const css = '@media (prefers-color-scheme: dark){:root:not([data-theme="light"]){--gold:#dda548;}}';
    expect(scanCss(css, 'f.css')).toEqual([]);
  });

  it('still flags a plain class block that merely mentions root', () => {
    expect(scanCss('.root-ish{color:#bada55;}', 'f.css').map((f) => f.sample)).toEqual(['#bada55']);
  });
});

describe('scanCss rules', () => {
  const only = (css, rule) => scanCss(css, 'f.css').filter((f) => f.rule === rule).map((f) => f.sample);

  it('flags raw hex, a type size off the scale, easing', () => {
    expect(only('.a{color:#bada55;}', 'raw-hex')).toEqual(['#bada55']);
    expect(only('.a{font-size:11px;}', 'raw-font-size')).toEqual(['font-size:11px']);
    expect(only('.a{font-size:13px;}', 'raw-font-size')).toEqual([]);
    expect(only('.a{transition:all .2s cubic-bezier(.4,0,.2,1);}', 'raw-easing'))
      .toEqual(['cubic-bezier(.4,0,.2,1)']);
  });

  it('flags a media query width that is not one of the named screen sizes', () => {
    expect(only('@media (max-width: 760px) { .a{} }', 'off-scale-breakpoint')).toEqual(['(max-width: 760px)']);
    expect(only('@media (max-width:768px) and (min-width:600px) { .a{} }', 'off-scale-breakpoint')).toEqual(['(min-width:600px)']);
    expect(only('@media (max-width: 768px) { .a{} }\n@media (min-width: 769px) {}\n@media (max-width: 480px) {}\n@media (max-width: 1100px) {}', 'off-scale-breakpoint')).toEqual([]);
    // Container sizes and plain declarations aren't screen sizes.
    expect(only('.a{max-width:760px;}', 'off-scale-breakpoint')).toEqual([]);
  });

  it('accepts tokenised equivalents', () => {
    expect(scanCss(
      '.a{color:var(--os-ink);font:var(--os-body);transition:opacity .15s ease;box-shadow:var(--os-menu-shadow);}',
      'f.css',
    )).toEqual([]);
  });

  it('does not flag non-px font sizes', () => {
    expect(only('.a{font-size:1.2rem;}', 'raw-font-size')).toEqual([]);
    expect(only('.a{font-size:clamp(28px,1.4rem + 1.6vw,40px);}', 'raw-font-size')).toEqual([]);
  });

  it('ignores hex inside url() data URIs', () => {
    expect(only(".a{background-image:url(\"data:image/svg+xml,%3Csvg fill='#ff0000'%3E\");}", 'raw-hex'))
      .toEqual([]);
  });

  it('exempts inset accent bars and white/black scrims from the shadow rule', () => {
    expect(only('.a{box-shadow:inset 3px 0 0 var(--gold2);}', 'raw-shadow')).toEqual([]);
    expect(only('.a{box-shadow:0 0 0 3px rgba(255,255,255,.2);}', 'raw-shadow')).toEqual([]);
    expect(only('.a{box-shadow:0 2px 8px rgba(14,12,10,.07);}', 'raw-shadow')).toHaveLength(1);
  });

  it('honours a /* token-ok */ reviewed exception', () => {
    expect(scanCss('.a{color:#bada55;} /* token-ok */', 'f.css')).toEqual([]);
  });
});

describe('ratchet behaviour', () => {
  it('passes when counts equal the baseline and fails when any category grows', () => {
    const counts = countByRule(scanAll());
    const baseline = loadBaseline();

    expect(findRegressions(counts, baseline)).toEqual([]);

    const worse = { ...counts, 'raw-hex': counts['raw-hex'] + 1 };
    const regressions = findRegressions(worse, baseline);
    expect(regressions).toHaveLength(1);
    expect(regressions[0].rule).toBe('raw-hex');
  });

  it('treats an absent baseline entry as zero tolerance', () => {
    expect(findRegressions({ 'raw-hex': 1 }, {})[0].allowed).toBe(0);
  });

  it('covers every rule in the committed baseline', () => {
    const baseline = loadBaseline();
    for (const rule of RULES) expect(baseline).toHaveProperty(rule.id);
  });
});
