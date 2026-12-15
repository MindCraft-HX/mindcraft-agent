'use strict';

const { maskSecret, tailOfText } = require('../shared/secretMask');

module.exports = {
  maskCodebuddySecret: maskSecret,
  tailOfText,
};
