import { createHash } from 'node:crypto';

// Normalize cosmetic differences before checking for another delivery.
export function fingerprint(text) {
  const words = text.normalize('NFKC').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  return createHash('sha256').update(words).digest('hex');
}

export function compose(input) {
  const text = String(input).normalize('NFKC').trim();
  if (!text || text.length > 280 || !/[a-z]/i.test(text)) throw Error('Invalid message length.');
  if (/[^\x20-\x7e\n]|https?:|www\.|@|[a-z0-9_-]{30,}/i.test(text)) {
    throw Error('Only plain text without links, handles or identifiers is allowed.');
  }
  return { text, key: fingerprint(text), phrase: '' };
}

export function overlaps(text, history) {
  const tokens = s => new Set(s.toLowerCase().match(/[a-z0-9]+/g) ?? []);
  const current = tokens(text);
  return history.some(previous => {
    const known = tokens(previous);
    const common = [...current].filter(word => known.has(word)).length;
    return common / Math.max(current.size, known.size, 1) >= 0.75;
  });
}
