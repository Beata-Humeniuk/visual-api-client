import * as path from 'path';
import { ApiModel, Operation } from '../src/model';
import { loadSpec } from '../src/spec';

export const FIXTURES = path.join(__dirname, '..', '..', 'test', 'fixtures');

export function fixture(name: string): Promise<ApiModel> {
  return loadSpec(path.join(FIXTURES, name));
}

export function op(model: ApiModel, id: string): Operation {
  const found = model.operations.find(o => o.id === id);
  if (!found) throw new Error('No operation ' + id);
  return found;
}

export const noFiles = async () => Buffer.alloc(0);
