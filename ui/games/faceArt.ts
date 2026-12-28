/// <reference types="expo/types" />
import type { ImageSourcePropType } from 'react-native';

/**
 * Every picture in assets/characters, by file name. Metro looks into the folder
 * when it bundles, so a new picture needs its name in cast.json and no code.
 */
const pictures = require.context('../../assets/characters', false, /\.(png|webp|jpg)$/);
const names = new Set(pictures.keys());

/** Null while there is no such file yet. */
export function faceArt(file: string): ImageSourcePropType | null {
  const name = `./${file}`;
  return names.has(name) ? pictures<ImageSourcePropType>(name) : null;
}
