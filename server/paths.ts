import path from 'node:path';
import { fileURLToPath } from 'node:url';
const directory = path.dirname(fileURLToPath(import.meta.url));
export const COMPILED_SERVER = path.basename(path.dirname(directory)) === 'dist-server';
export const PROJECT_ROOT = path.resolve(directory, COMPILED_SERVER ? '../..' : '..');
