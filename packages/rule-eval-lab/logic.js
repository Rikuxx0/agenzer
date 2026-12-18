'use strict';

const VALUES = Object.freeze(['TRUE', 'FALSE', 'UNKNOWN']);

function not(value) {
  if (value === 'TRUE') return 'FALSE';
  if (value === 'FALSE') return 'TRUE';
  return 'UNKNOWN';
}

function and(values) {
  if (values.includes('FALSE')) return 'FALSE';
  if (values.every(value => value === 'TRUE')) return 'TRUE';
  return 'UNKNOWN';
}

function or(values) {
  if (values.includes('TRUE')) return 'TRUE';
  if (values.every(value => value === 'FALSE')) return 'FALSE';
  return 'UNKNOWN';
}

module.exports = { VALUES, not, and, or };
