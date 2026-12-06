import fs from 'node:fs';
const surahs = JSON.parse(fs.readFileSync(new URL('./data/surahs.json', import.meta.url), 'utf8'));
const prefix = [0];
for (const s of surahs) prefix.push(prefix[prefix.length - 1] + s.ayat);

export const SURAHS = surahs;
export const TOTAL_AYAT = prefix[prefix.length - 1];
export const ayahsIn = (surah) => surahs[surah - 1]?.ayat;
// Absolute 1-based ayah index across the Mushaf; assumes (surah, ayah) already validated.
export const absIndex = (surah, ayah) => prefix[surah - 1] + ayah;
