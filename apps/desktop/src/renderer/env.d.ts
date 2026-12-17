import type { IvmApi } from '@ivm/shared';

declare global {
  interface Window { ivm: IvmApi }
}
export {};
