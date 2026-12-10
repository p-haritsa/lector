/**
 * Kokoro-82M: the natural-sounding engine. One model serves every voice, so the
 * 156 MB download happens once and each extra voice after that costs ~0.5 MB.
 *
 * Phonemes come from the same espeak-ng WASM that Piper already uses, so adding
 * this engine cost no extra phonemiser. Every phoneme espeak-ng emits for
 * en-us and en-gb-x-rp is present in the vocabulary below (verified by diffing
 * the two inventories), so the mapping is a plain lookup with no substitutions.
 *
 * Model: https://huggingface.co/onnx-community/Kokoro-82M-v1.0-ONNX (Apache-2.0)
 * Grades below are the model card's own estimates of training-data quality and
 * quantity, copied verbatim; Spanish and Portuguese have none published.
 */

export const KOKORO_MODEL = {
  /**
   * q8f16, NOT fp16. The fp16 build is ~1.4x faster here, and it was shipped
   * first for that reason, but it returns a waveform of all zeros for certain
   * inputs: 5 of 32 real sentences came back as perfectly silent audio of the
   * correct length and header, on both voices tested, reproducibly. q8f16 and
   * the int8 build both render all 32 correctly; q8f16 is the smaller and
   * marginally quicker of the two, and halves the download.
   */
  url: 'https://huggingface.co/onnx-community/Kokoro-82M-v1.0-ONNX/resolve/main/onnx/model_q8f16.onnx',
  bytes: 86033585,
  id: 'kokoro-v1.0-q8f16',
  sampleRate: 24000,
} as const;

export const KOKORO_VOICE_BASE =
  'https://huggingface.co/onnx-community/Kokoro-82M-v1.0-ONNX/resolve/main/voices';

/** Each voice is a 510 x 256 float32 style matrix, indexed by token count. */
export const KOKORO_VOICE_BYTES = 522240;
export const KOKORO_STYLE_ROWS = 510;
export const KOKORO_STYLE_DIM = 256;

/**
 * Token budget. The style matrix has 510 rows, so 510 is the hard ceiling, but
 * the model card warns voices rush past ~400 tokens, so we split well before it.
 */
export const KOKORO_MAX_TOKENS = 510;
export const KOKORO_SPLIT_TOKENS = 320;

export interface KokoroVoice {
  id: string;
  name: string;
  langName: string;
  country: string;
  female: boolean;
  /** model card's overall grade; '' where none is published */
  grade: string;
  /** espeak-ng voice used to phonemise for this voice */
  espeak: string;
  /**
   * How well the espeak-ng phonemiser serves this voice's language:
   * full       - every phoneme espeak emits is in Kokoro's vocabulary
   * limited    - a few phonemes are dropped; intelligible but degraded
   * unsupported- enough is lost to sound wrong (Mandarin loses its tones)
   */
  support: 'full' | 'limited' | 'unsupported';
  /** reads well over a long book: C+ or better on hours of training data */
  rec?: boolean;
}

export const KOKORO_VOICES: KokoroVoice[] = [
  {"id": "af_heart", "name": "Heart", "langName": "English", "country": "United States", "female": true, "grade": "A", "espeak": "en-us", "support": "full", "rec": true},
  {"id": "af_bella", "name": "Bella", "langName": "English", "country": "United States", "female": true, "grade": "A-", "espeak": "en-us", "support": "full", "rec": true},
  {"id": "af_nicole", "name": "Nicole", "langName": "English", "country": "United States", "female": true, "grade": "B-", "espeak": "en-us", "support": "full", "rec": true},
  {"id": "af_aoede", "name": "Aoede", "langName": "English", "country": "United States", "female": true, "grade": "C+", "espeak": "en-us", "support": "full", "rec": true},
  {"id": "af_kore", "name": "Kore", "langName": "English", "country": "United States", "female": true, "grade": "C+", "espeak": "en-us", "support": "full", "rec": true},
  {"id": "af_sarah", "name": "Sarah", "langName": "English", "country": "United States", "female": true, "grade": "C+", "espeak": "en-us", "support": "full", "rec": true},
  {"id": "am_fenrir", "name": "Fenrir", "langName": "English", "country": "United States", "female": false, "grade": "C+", "espeak": "en-us", "support": "full", "rec": true},
  {"id": "am_michael", "name": "Michael", "langName": "English", "country": "United States", "female": false, "grade": "C+", "espeak": "en-us", "support": "full", "rec": true},
  {"id": "am_puck", "name": "Puck", "langName": "English", "country": "United States", "female": false, "grade": "C+", "espeak": "en-us", "support": "full", "rec": true},
  {"id": "af_alloy", "name": "Alloy", "langName": "English", "country": "United States", "female": true, "grade": "C", "espeak": "en-us", "support": "full"},
  {"id": "af_nova", "name": "Nova", "langName": "English", "country": "United States", "female": true, "grade": "C", "espeak": "en-us", "support": "full"},
  {"id": "af_sky", "name": "Sky", "langName": "English", "country": "United States", "female": true, "grade": "C-", "espeak": "en-us", "support": "full"},
  {"id": "af_jessica", "name": "Jessica", "langName": "English", "country": "United States", "female": true, "grade": "D", "espeak": "en-us", "support": "full"},
  {"id": "af_river", "name": "River", "langName": "English", "country": "United States", "female": true, "grade": "D", "espeak": "en-us", "support": "full"},
  {"id": "am_echo", "name": "Echo", "langName": "English", "country": "United States", "female": false, "grade": "D", "espeak": "en-us", "support": "full"},
  {"id": "am_eric", "name": "Eric", "langName": "English", "country": "United States", "female": false, "grade": "D", "espeak": "en-us", "support": "full"},
  {"id": "am_liam", "name": "Liam", "langName": "English", "country": "United States", "female": false, "grade": "D", "espeak": "en-us", "support": "full"},
  {"id": "am_onyx", "name": "Onyx", "langName": "English", "country": "United States", "female": false, "grade": "D", "espeak": "en-us", "support": "full"},
  {"id": "am_santa", "name": "Santa", "langName": "English", "country": "United States", "female": false, "grade": "D-", "espeak": "en-us", "support": "full"},
  {"id": "am_adam", "name": "Adam", "langName": "English", "country": "United States", "female": false, "grade": "F+", "espeak": "en-us", "support": "full"},
  {"id": "bf_emma", "name": "Emma", "langName": "English", "country": "Great Britain", "female": true, "grade": "B-", "espeak": "en-gb-x-rp", "support": "full", "rec": true},
  {"id": "bf_isabella", "name": "Isabella", "langName": "English", "country": "Great Britain", "female": true, "grade": "C", "espeak": "en-gb-x-rp", "support": "full"},
  {"id": "bm_fable", "name": "Fable", "langName": "English", "country": "Great Britain", "female": false, "grade": "C", "espeak": "en-gb-x-rp", "support": "full"},
  {"id": "bm_george", "name": "George", "langName": "English", "country": "Great Britain", "female": false, "grade": "C", "espeak": "en-gb-x-rp", "support": "full"},
  {"id": "bm_lewis", "name": "Lewis", "langName": "English", "country": "Great Britain", "female": false, "grade": "D+", "espeak": "en-gb-x-rp", "support": "full", "rec": true},
  {"id": "bf_alice", "name": "Alice", "langName": "English", "country": "Great Britain", "female": true, "grade": "D", "espeak": "en-gb-x-rp", "support": "full"},
  {"id": "bf_lily", "name": "Lily", "langName": "English", "country": "Great Britain", "female": true, "grade": "D", "espeak": "en-gb-x-rp", "support": "full"},
  {"id": "bm_daniel", "name": "Daniel", "langName": "English", "country": "Great Britain", "female": false, "grade": "D", "espeak": "en-gb-x-rp", "support": "full"},
  {"id": "hf_alpha", "name": "Alpha", "langName": "Hindi", "country": "India", "female": true, "grade": "C", "espeak": "hi", "support": "full"},
  {"id": "hf_beta", "name": "Beta", "langName": "Hindi", "country": "India", "female": true, "grade": "C", "espeak": "hi", "support": "full"},
  {"id": "hm_omega", "name": "Omega", "langName": "Hindi", "country": "India", "female": false, "grade": "C", "espeak": "hi", "support": "full"},
  {"id": "hm_psi", "name": "Psi", "langName": "Hindi", "country": "India", "female": false, "grade": "C", "espeak": "hi", "support": "full"},
  {"id": "ff_siwis", "name": "Siwis", "langName": "French", "country": "France", "female": true, "grade": "B-", "espeak": "fr-fr", "support": "full"},
  {"id": "if_sara", "name": "Sara", "langName": "Italian", "country": "Italy", "female": true, "grade": "C", "espeak": "it", "support": "full"},
  {"id": "im_nicola", "name": "Nicola", "langName": "Italian", "country": "Italy", "female": false, "grade": "C", "espeak": "it", "support": "full"},
  {"id": "zf_xiaobei", "name": "Xiaobei", "langName": "Chinese", "country": "China", "female": true, "grade": "D", "espeak": "cmn", "support": "unsupported"},
  {"id": "zf_xiaoni", "name": "Xiaoni", "langName": "Chinese", "country": "China", "female": true, "grade": "D", "espeak": "cmn", "support": "unsupported"},
  {"id": "zf_xiaoxiao", "name": "Xiaoxiao", "langName": "Chinese", "country": "China", "female": true, "grade": "D", "espeak": "cmn", "support": "unsupported"},
  {"id": "zf_xiaoyi", "name": "Xiaoyi", "langName": "Chinese", "country": "China", "female": true, "grade": "D", "espeak": "cmn", "support": "unsupported"},
  {"id": "zm_yunjian", "name": "Yunjian", "langName": "Chinese", "country": "China", "female": false, "grade": "D", "espeak": "cmn", "support": "unsupported"},
  {"id": "zm_yunxi", "name": "Yunxi", "langName": "Chinese", "country": "China", "female": false, "grade": "D", "espeak": "cmn", "support": "unsupported"},
  {"id": "zm_yunxia", "name": "Yunxia", "langName": "Chinese", "country": "China", "female": false, "grade": "D", "espeak": "cmn", "support": "unsupported"},
  {"id": "zm_yunyang", "name": "Yunyang", "langName": "Chinese", "country": "China", "female": false, "grade": "D", "espeak": "cmn", "support": "unsupported"},
  {"id": "ef_dora", "name": "Dora", "langName": "Spanish", "country": "Spain", "female": true, "grade": "", "espeak": "es", "support": "full"},
  {"id": "em_alex", "name": "Alex", "langName": "Spanish", "country": "Spain", "female": false, "grade": "", "espeak": "es", "support": "full"},
  {"id": "em_santa", "name": "Santa", "langName": "Spanish", "country": "Spain", "female": false, "grade": "", "espeak": "es", "support": "full"},
  {"id": "jf_alpha", "name": "Alpha", "langName": "Japanese", "country": "Japan", "female": true, "grade": "C+", "espeak": "ja", "support": "unsupported"},
  {"id": "jf_gongitsune", "name": "Gongitsune", "langName": "Japanese", "country": "Japan", "female": true, "grade": "C", "espeak": "ja", "support": "unsupported"},
  {"id": "jf_tebukuro", "name": "Tebukuro", "langName": "Japanese", "country": "Japan", "female": true, "grade": "C", "espeak": "ja", "support": "unsupported"},
  {"id": "jf_nezumi", "name": "Nezumi", "langName": "Japanese", "country": "Japan", "female": true, "grade": "C-", "espeak": "ja", "support": "unsupported"},
  {"id": "jm_kumo", "name": "Kumo", "langName": "Japanese", "country": "Japan", "female": false, "grade": "C-", "espeak": "ja", "support": "unsupported"},
  {"id": "pf_dora", "name": "Dora", "langName": "Portuguese", "country": "Brazil", "female": true, "grade": "", "espeak": "pt-br", "support": "full"},
  {"id": "pm_alex", "name": "Alex", "langName": "Portuguese", "country": "Brazil", "female": false, "grade": "", "espeak": "pt-br", "support": "full"},
  {"id": "pm_santa", "name": "Santa", "langName": "Portuguese", "country": "Brazil", "female": false, "grade": "", "espeak": "pt-br", "support": "full"},
];

export const kokoroVoiceById = (id: string) => KOKORO_VOICES.find((v) => v.id === id);
export const isKokoro = (voiceId: string) => voiceId.startsWith('kokoro:');
export const kokoroId = (voice: string) => `kokoro:${voice}`;
export const kokoroVoiceName = (voiceId: string) => voiceId.replace(/^kokoro:/, '');

/** Phoneme -> token id. espeak-ng IPA maps straight onto this. */
export const KOKORO_VOCAB: Record<string, number> = {
  "$": 0,
  ";": 1,
  ":": 2,
  ",": 3,
  ".": 4,
  "!": 5,
  "?": 6,
  "—": 9,
  "…": 10,
  "\"": 11,
  "(": 12,
  ")": 13,
  "“": 14,
  "”": 15,
  " ": 16,
  "̃": 17,
  "ʣ": 18,
  "ʥ": 19,
  "ʦ": 20,
  "ʨ": 21,
  "ᵝ": 22,
  "ꭧ": 23,
  "A": 24,
  "I": 25,
  "O": 31,
  "Q": 33,
  "S": 35,
  "T": 36,
  "W": 39,
  "Y": 41,
  "ᵊ": 42,
  "a": 43,
  "b": 44,
  "c": 45,
  "d": 46,
  "e": 47,
  "f": 48,
  "h": 50,
  "i": 51,
  "j": 52,
  "k": 53,
  "l": 54,
  "m": 55,
  "n": 56,
  "o": 57,
  "p": 58,
  "q": 59,
  "r": 60,
  "s": 61,
  "t": 62,
  "u": 63,
  "v": 64,
  "w": 65,
  "x": 66,
  "y": 67,
  "z": 68,
  "ɑ": 69,
  "ɐ": 70,
  "ɒ": 71,
  "æ": 72,
  "β": 75,
  "ɔ": 76,
  "ɕ": 77,
  "ç": 78,
  "ɖ": 80,
  "ð": 81,
  "ʤ": 82,
  "ə": 83,
  "ɚ": 85,
  "ɛ": 86,
  "ɜ": 87,
  "ɟ": 90,
  "ɡ": 92,
  "ɥ": 99,
  "ɨ": 101,
  "ɪ": 102,
  "ʝ": 103,
  "ɯ": 110,
  "ɰ": 111,
  "ŋ": 112,
  "ɳ": 113,
  "ɲ": 114,
  "ɴ": 115,
  "ø": 116,
  "ɸ": 118,
  "θ": 119,
  "œ": 120,
  "ɹ": 123,
  "ɾ": 125,
  "ɻ": 126,
  "ʁ": 128,
  "ɽ": 129,
  "ʂ": 130,
  "ʃ": 131,
  "ʈ": 132,
  "ʧ": 133,
  "ʊ": 135,
  "ʋ": 136,
  "ʌ": 138,
  "ɣ": 139,
  "ɤ": 140,
  "χ": 142,
  "ʎ": 143,
  "ʒ": 147,
  "ʔ": 148,
  "ˈ": 156,
  "ˌ": 157,
  "ː": 158,
  "ʰ": 162,
  "ʲ": 164,
  "↓": 169,
  "→": 171,
  "↗": 172,
  "↘": 173,
  "ᵻ": 177,
};

/**
 * Turn espeak-ng phonemes into Kokoro token ids, bracketed by the boundary
 * token the model expects. Phonemes outside the vocabulary are dropped rather
 * than guessed at; for en-us and en-gb-x-rp there are none.
 */
export function kokoroTokens(phonemes: string[]): number[] {
  const ids: number[] = [0];
  for (const p of phonemes) {
    const t = KOKORO_VOCAB[p];
    if (t !== undefined) ids.push(t);
  }
  ids.push(0);
  return ids;
}
