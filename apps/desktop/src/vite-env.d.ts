/// <reference types="vite/client" />

declare module '*.vrm?url' {
  const src: string;
  export default src;
}

declare module '*.vrma?url' {
  const src: string;
  export default src;
}

declare module '*.glb?url' {
  const src: string;
  export default src;
}
