'use strict';

module.exports = {
  ...require('./canonical'),
  ...require('./registry'),
  ...require('./schema'),
  ...require('./logic'),
  ...require('./evaluator'),
  ...require('./model-c'),
  ...require('./compositional'),
  ...require('./fixtures'),
  ...require('./rules')
};
