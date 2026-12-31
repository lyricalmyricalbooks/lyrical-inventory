// Files the build understands and the type checker doesn't.
declare module '*.css';
declare module '*?raw' { const text: string; export default text; }
declare module 'virtual:pwa-register' { export function registerSW(options?: object): (reload?: boolean) => Promise<void>; }
declare module 'https://*';
