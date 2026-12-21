import {resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

const defaultDir=fileURLToPath(new URL('../data/',import.meta.url));
export const dataPath=name=>resolve(process.env.DATA_DIR||defaultDir,name);
