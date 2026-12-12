import { randomUUID, randomInt } from 'node:crypto';

export const newId = () => randomUUID().replace(/-/g, '').slice(0, 16);

// No 0/O/1/I/L so codes survive being read out over a call.
const ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
export const newJoinCode = () => Array.from({ length: 6 }, () => ALPHABET[randomInt(ALPHABET.length)]).join('');
