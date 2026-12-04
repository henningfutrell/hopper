import { describe, expect, it } from 'vitest';
import { memoryScopeOf, memoryStoreKeyOf, memoryStoreOf, memoryStoresFor, memoryStoresProblem } from '../../src/domain/memory-stores.ts';

describe('memory stores (issue #3174 part 6)', () => {
  it('reads the kind of store each key names', () => {
    expect(memoryScopeOf('acme/app')).toBe('repo');
    expect(memoryScopeOf('org:acme')).toBe('org');
    expect(memoryScopeOf('global')).toBe('global');
    expect(memoryScopeOf('conductor:3f2a-11')).toBe('conductor');
    expect(memoryScopeOf('private:ops-bot')).toBe('private');
    for (const bad of ['acme', 'org:', 'org:a/b', 'team:x', 'private:', 'Acme/App', 'acme/*']) expect(memoryScopeOf(bad)).toBeUndefined();
    expect(memoryStoreKeyOf(' Org:Acme ')).toBe('org:acme');
    expect(memoryStoreKeyOf('nothing')).toBeUndefined();
  });

  it('places an entry by its store, else its repository', () => {
    expect(memoryStoreOf({ repo: 'acme/app' })).toBe('acme/app');
    expect(memoryStoreOf({ store: 'global' })).toBe('global');
  });

  it('a job reads its repository, its org and the global store, and a private store only when a reader names it', () => {
    const stores = { 'private:ops': { readers: ['acme/*'] }, 'private:solo': { readers: ['acme/app'] }, 'private:c': { readers: ['conductor:c1'] } };
    expect(memoryStoresFor(undefined, { repo: 'Acme/App' })).toEqual(['acme/app', 'org:acme', 'global']);
    expect(memoryStoresFor(stores, { repo: 'acme/app' })).toEqual(['acme/app', 'org:acme', 'global', 'private:ops', 'private:solo']);
    expect(memoryStoresFor(stores, { repo: 'acme/other' })).toEqual(['acme/other', 'org:acme', 'global', 'private:ops']);
    expect(memoryStoresFor(stores, { repo: 'umbrella/app' })).toEqual(['umbrella/app', 'org:umbrella', 'global']);
    expect(memoryStoresFor(stores, { conductor: 'c1' })).toEqual(['conductor:c1', 'global', 'private:c']);
    expect(memoryStoresFor(stores, { conductor: 'c2' })).toEqual(['conductor:c2', 'global']);
  });

  it('checks the private stores\' setting', () => {
    expect(memoryStoresProblem({ 'private:ops': { readers: ['acme/app', 'acme/*', 'conductor:c1'] } })).toBeUndefined();
    expect(memoryStoresProblem({ 'org:acme': { readers: [] } })).toMatch(/no private store/);
    expect(memoryStoresProblem({ 'private:ops': { readers: ['global'] } })).toMatch(/no reader/);
    expect(memoryStoresProblem({ 'private:ops': { readers: [], other: 1 } })).toMatch(/only readers/);
    expect(memoryStoresProblem([])).toMatch(/a map/);
  });
});
