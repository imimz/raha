'use strict';
// Also read on the phone, where there is no "process".
module.exports = { LINUX: typeof process === 'object' && process.platform === 'linux' };
