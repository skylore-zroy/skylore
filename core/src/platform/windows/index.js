'use strict'
// Windows flat platform entry. The public selector (core/src/platform/index.js)
// loads this CommonJS object only on process.platform === 'win32'. It exposes
// the OS-01 contract methods, the OS-05 client methods and the OS-03 runtime
// helpers through windows/adapter/index.js. Loading performs no native I/O.
const {platform}=require('./adapter')

module.exports=platform
