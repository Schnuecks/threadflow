declare module "d3-force-3d" {
  interface Force {
    (alpha: number): void;
    strength(s: number): Force;
  }
  export function forceX<N>(x?: number | ((node: N) => number)): Force;
  export function forceY<N>(y?: number | ((node: N) => number)): Force;
  export function forceZ<N>(z?: number | ((node: N) => number)): Force;
}
