import type { MetadataRoute } from "next";
export default function manifest(): MetadataRoute.Manifest {
  return {
    id: "/", name: "NovaChat AI", short_name: "NovaChat", description: "Your business workspace and notifications",
    start_url: "/dashboard", scope: "/", display: "standalone", background_color: "#050814", theme_color: "#050814",
    icons: [
      { src: "/icons/icon-192.png", sizes: "192x192", type: "image/png", purpose: "any" },
      { src: "/icons/icon-512.png", sizes: "512x512", type: "image/png", purpose: "any" }
    ]
  };
}
