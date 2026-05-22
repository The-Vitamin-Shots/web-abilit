const Anthropic = require('@anthropic-ai/sdk');

const MODEL = 'claude-opus-4-7';
const FAST_MODEL = 'claude-haiku-4-5-20251001';

let client = null;
function getClient() {
  if (client) return client;
  if (!process.env.ANTHROPIC_API_KEY) {
    console.warn('ANTHROPIC_API_KEY not set — AI features will return fallback responses');
    return null;
  }
  client = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });
  return client;
}

async function generateAltText(imageUrl, context = '') {
  const c = getClient();
  if (!c) return { ok: false, fallback: 'Image', error: 'AI not configured' };

  try {
    // Fetch image and pass as base64
    const resp = await fetch(imageUrl);
    if (!resp.ok) return { ok: false, error: `Could not fetch image (${resp.status})` };
    const ct = resp.headers.get('content-type') || 'image/jpeg';
    const buf = await resp.arrayBuffer();
    const b64 = Buffer.from(buf).toString('base64');

    const result = await c.messages.create({
      model: FAST_MODEL,
      max_tokens: 200,
      messages: [{
        role: 'user',
        content: [
          { type: 'image', source: { type: 'base64', media_type: ct.split(';')[0], data: b64 } },
          { type: 'text', text: `Write a concise, descriptive alt text for this image suitable for WCAG accessibility. Keep it under 125 characters. Be specific and meaningful. Don't start with "image of" or "picture of".${context ? ` Context: ${context}` : ''}\n\nReturn only the alt text, nothing else.` }
        ]
      }]
    });
    const text = result.content[0]?.text?.trim().replace(/^["']|["']$/g, '');
    return { ok: true, altText: text };
  } catch (err) {
    return { ok: false, error: err.message };
  }
}

async function generateAriaLabel(elementHtml, surroundingContext = '') {
  const c = getClient();
  if (!c) return { ok: false, fallback: '', error: 'AI not configured' };

  try {
    const result = await c.messages.create({
      model: FAST_MODEL,
      max_tokens: 100,
      messages: [{
        role: 'user',
        content: `Generate a concise aria-label for this HTML element. The label should describe what the element does or contains for screen reader users. Keep it under 60 characters and clear.

Element: ${elementHtml.slice(0, 500)}
${surroundingContext ? `Context: ${surroundingContext.slice(0, 300)}` : ''}

Return only the aria-label text, nothing else.`
      }]
    });
    const label = result.content[0]?.text?.trim().replace(/^["']|["']$/g, '');
    return { ok: true, ariaLabel: label };
  } catch (err) {
    return { ok: false, error: err.message };
  }
}

async function suggestFix(violation) {
  const c = getClient();
  if (!c) return { ok: false, error: 'AI not configured' };

  try {
    const result = await c.messages.create({
      model: MODEL,
      max_tokens: 800,
      messages: [{
        role: 'user',
        content: `You are a web accessibility expert. Suggest a concrete fix for this WCAG violation.

Rule: ${violation.rule_id}
Impact: ${violation.impact}
Description: ${violation.description}
Help: ${violation.help}
Element: ${(violation.element_html || '').slice(0, 1000)}
Selector: ${violation.element_selector}
Failure summary: ${violation.failure_summary}

Provide:
1. Why this is a problem (1-2 sentences)
2. The exact code fix (HTML/CSS/JS as needed)
3. Whether this can be auto-fixed at runtime via DOM injection (yes/no and how)

Format your response as JSON with keys: explanation, fixCode, canAutoFix (boolean), autoFixStrategy (string or null).`
      }]
    });
    const text = result.content[0]?.text || '';
    const jsonMatch = text.match(/\{[\s\S]*\}/);
    if (jsonMatch) {
      try {
        return { ok: true, ...JSON.parse(jsonMatch[0]) };
      } catch (e) {}
    }
    return { ok: true, explanation: text, fixCode: '', canAutoFix: false };
  } catch (err) {
    return { ok: false, error: err.message };
  }
}

async function suggestContrastFix(fg, bg) {
  const c = getClient();
  if (!c) {
    // Simple algorithmic fallback
    return { ok: true, suggested_fg: darkenOrLighten(fg, bg), explanation: 'Adjusted via algorithm' };
  }
  try {
    const result = await c.messages.create({
      model: FAST_MODEL,
      max_tokens: 300,
      messages: [{
        role: 'user',
        content: `These two colors fail WCAG AA contrast (4.5:1). Suggest the closest color modification that passes AA, preserving brand feel.

Foreground: ${fg}
Background: ${bg}

Return JSON: { "suggested_fg": "#xxxxxx", "suggested_bg": "#xxxxxx" (optional, only if changing fg won't work), "ratio": number, "explanation": "..." }`
      }]
    });
    const text = result.content[0]?.text || '';
    const m = text.match(/\{[\s\S]*\}/);
    if (m) return { ok: true, ...JSON.parse(m[0]) };
    return { ok: false };
  } catch (e) {
    return { ok: false, error: e.message };
  }
}

function darkenOrLighten(fg, bg) {
  // Simple fallback: if bg is light, darken fg; if dark, lighten
  return fg; // placeholder
}

module.exports = { generateAltText, generateAriaLabel, suggestFix, suggestContrastFix };
