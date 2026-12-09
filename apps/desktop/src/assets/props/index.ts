import mioFluteUrl from './mio-flute.glb?url';
import mioDiaryUrl from './mio-diary.glb?url';
import mioPenUrl from './mio-pen.glb?url';

export type MioPropId = 'mio-flute' | 'mio-diary' | 'mio-pen';

export const MIO_PROP_URLS: Readonly<Record<MioPropId, string>> = {
  'mio-flute': mioFluteUrl,
  'mio-diary': mioDiaryUrl,
  'mio-pen': mioPenUrl,
};

export const MIO_PROP_IDS: readonly MioPropId[] = ['mio-flute', 'mio-diary', 'mio-pen'];
