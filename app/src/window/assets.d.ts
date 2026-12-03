// An imported picture is its address in the built page (Vite).
declare module "*.svg" {
  const url: string;
  export default url;
}
