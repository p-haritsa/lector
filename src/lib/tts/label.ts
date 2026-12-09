/**
 * One place that turns a stored voice id into something worth showing a person,
 * whichever engine it belongs to. Ids look like `en_US-amy-medium` for Piper
 * and `kokoro:af_heart` for Kokoro, and neither is fit to put in a dropdown.
 */
import { voiceById, voiceLabel } from './voices';
import { isKokoro, kokoroVoiceById, kokoroVoiceName } from './kokoro';

/** Full label: name, where the voice is from, and how it was made. */
export function labelFor(id: string): string {
  if (isKokoro(id)) {
    const v = kokoroVoiceById(kokoroVoiceName(id));
    return v ? `${v.name} · ${v.country}` : kokoroVoiceName(id);
  }
  const v = voiceById(id);
  return v ? voiceLabel(v) : id;
}

/** Short label, for places with little room such as the reader's voice menu. */
export function shortLabelFor(id: string): string {
  if (isKokoro(id)) {
    const v = kokoroVoiceById(kokoroVoiceName(id));
    return v ? v.name : kokoroVoiceName(id);
  }
  const v = voiceById(id);
  return v ? v.name.replace(/_/g, ' ') : id;
}
