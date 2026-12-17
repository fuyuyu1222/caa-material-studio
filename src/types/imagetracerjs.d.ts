declare module 'imagetracerjs' {
  type Segment = { x1: number; y1: number; x2: number; y2: number } &
    ({ type: 'L' } | { type: 'Q'; x3: number; y3: number });
  const tracer: {
    imagedataToTracedata(image: ImageData, options: {
      pal: { r: number; g: number; b: number; a: number }[];
      colorquantcycles: number;
      pathomit: number;
      ltres: number;
      qtres: number;
    }): { layers: { segments: Segment[] }[][] };
  };
  export default tracer;
}
