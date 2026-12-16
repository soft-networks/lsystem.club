/* ./worker/custom.d.ts */
// worker-loader (2.x) exports a factory that starts the worker
declare module "worker-loader!*" {
  const createWorker: () => Worker;
  export default createWorker;
}
