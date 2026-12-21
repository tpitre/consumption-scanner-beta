// Several files each start multiple real CLI processes. Bound parallel file
// execution so process startup does not exhaust the per-test timeout.
export default { test: { maxWorkers: 2 } };
