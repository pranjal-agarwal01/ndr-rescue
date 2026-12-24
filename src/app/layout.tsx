import type { ReactNode } from "react";

export const metadata = { title: "NDR Rescue", description: "Dellivery NDR Rescue" };

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
