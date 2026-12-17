'use strict'
const {check}=require('./errors')
// Resolve once per process. Neither runtime records nor project configuration
// can choose a backend or supply an implementation path.
function runtime(backend){
  for(const method of ['defaultHome','privateDir','ownedDirectory','checkedFile','protectFile','syncDir',
    'exclusively','launch','listen','validateEndpoint','connect','isGone','terminate']){
    check(typeof backend?.[method]==='function','INVALID_PLATFORM')
  }
  return backend
}
module.exports={runtime}
