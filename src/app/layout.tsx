import type { Metadata } from "next";
import Script from "next/script";
import {
  DM_Sans,
  DM_Mono,
  Inter,
  Geist,
  JetBrains_Mono,
  Roboto_Mono,
} from "next/font/google";
import "./globals.css";
import { Providers } from "./providers";

const dmSans = DM_Sans({
  subsets: ["latin"],
  variable: "--font-dm-sans",
  display: "swap",
});

const dmMono = DM_Mono({
  subsets: ["latin"],
  weight: ["400", "500"],
  variable: "--font-dm-mono",
  display: "swap",
});

const inter = Inter({
  subsets: ["latin"],
  variable: "--font-inter",
  display: "swap",
});

const geistSans = Geist({
  subsets: ["latin"],
  variable: "--font-geist-sans",
  display: "swap",
});

const jetbrainsMono = JetBrains_Mono({
  subsets: ["latin"],
  variable: "--font-jetbrains-mono",
  display: "swap",
});

const robotoMono = Roboto_Mono({
  subsets: ["latin"],
  variable: "--font-roboto-mono",
  display: "swap",
});

const siteName = "OHMployee";
const siteDescription =
  "OHMployee workforce operations platform — manage plantilla, vacancies, approvals, and HR operations for your team.";
const siteUrl = process.env.NEXT_PUBLIC_SITE_URL || "https://ohmployee.vercel.app";

export const metadata: Metadata = {
  metadataBase: new URL(siteUrl),
  title: {
    template: "%s | OHMployee",
    default: siteName,
  },
  description: siteDescription,
  keywords: [
    "ohmployee",
    "workforce operations",
    "plantilla",
    "vacancy management",
    "HR operations",
    "employee management",
    "Philippines",
  ],
  authors: [{ name: "OHMployee" }],
  creator: "OHMployee",
  publisher: "OHMployee",
  robots: {
    index: true,
    follow: true,
    googleBot: {
      index: true,
      follow: true,
      "max-video-preview": -1,
      "max-image-preview": "large",
      "max-snippet": -1,
    },
  },
  openGraph: {
    title: siteName,
    description: siteDescription,
    url: siteUrl,
    siteName,
    locale: "en_PH",
    type: "website",
    images: [
      {
        url: "/images/ohm_logo.jpg",
        width: 1200,
        height: 630,
        alt: siteName,
      },
    ],
  },
  twitter: {
    card: "summary_large_image",
    title: siteName,
    description: siteDescription,
    images: ["/images/ohm_logo.jpg"],
    creator: "@ohmployee",
  },
  icons: {
    icon: "/images/ohm_logo_transparent.png",
    apple: "/images/ohm_logo.jpg",
  },
  manifest: "/site.webmanifest",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html
      lang="en"
      data-font="Inter"
      suppressHydrationWarning
      className={`h-full antialiased ${dmSans.variable} ${dmMono.variable} ${inter.variable} ${geistSans.variable} ${jetbrainsMono.variable} ${robotoMono.variable}`}
    >
      <head>
        <Script src="/scripts/theme-init.js" strategy="beforeInteractive" />
      </head>
      <body className="min-h-full flex flex-col">
        <Providers>{children}</Providers>
      </body>
    </html>
  );
}

