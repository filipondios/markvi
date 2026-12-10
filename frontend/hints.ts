// Labels for the link hints mode (Vimium style). With few links
// one letter is enough; from 27 on, two are used so that no label is
// a prefix of another and there is no ambiguity while typing.

const ALPHABET = "asdfghjklqwertyuiopzxcvbnm";

export function hintLabels(count: number): string[] {
  if (count <= 0) return [];
  if (count <= ALPHABET.length) return Array.from(ALPHABET.slice(0, count));

  const labels: string[] = [];
  for (const first of ALPHABET) {
    for (const second of ALPHABET) {
      labels.push(first + second);
      if (labels.length === count) return labels;
    }
  }
  return labels;
}
