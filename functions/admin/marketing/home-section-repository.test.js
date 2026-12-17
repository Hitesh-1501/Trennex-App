'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { publicSections } = require('./home-section-repository');

const doc = (id, data) => ({ id, exists: true, data: () => data });
const product = { status: 'ACTIVE', availability: 'IN_STOCK' };

test('managed Featured section uses selected products and preserves dynamic fallback', async () => {
  const collections = {
    marketingHomeSections: [doc('sec_selected', {
      title: 'Selected saree', type: 'FEATURED_PRODUCTS', status: 'PUBLISHED',
      active: true, sortOrder: 0, productIds: ['prd_saree'], campaignId: null,
    }), doc('sec_dynamic', {
      title: 'Unselected featured', type: 'FEATURED_PRODUCTS', status: 'PUBLISHED',
      active: true, sortOrder: 1, productIds: [], campaignId: null,
    })],
    homeSections: [doc('legacy_featured', {
      title: 'Legacy featured', type: 'FEATURED_PRODUCTS', active: true, sortOrder: 2,
    })],
    products: [doc('prd_phone', product)],
  };
  const db = {
    collection(name) {
      return {
        where() {
          return { limit() {
            return { get: async () => ({
              docs: collections[name], size: collections[name].length,
            }) };
          } };
        },
      };
    },
    doc(path) { return { id: path.split('/').at(-1) }; },
  };
  const read = async (ref) => doc(ref.id, product);
  const sections = await publicSections(db, Date.now(), [], read);
  assert.deepEqual(sections.map((section) => section.productIds), [
    ['prd_saree'], ['prd_phone'], ['prd_phone'],
  ]);
});
