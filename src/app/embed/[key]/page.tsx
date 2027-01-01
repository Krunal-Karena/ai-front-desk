import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { getBusinessByPublicKey } from "@/lib/db/conversations";
import { defaultGreeting, readableTextColor } from "@/lib/widget/appearance";
import { EmbedChat } from "./embed-chat";

// Chat pages of individual businesses have no business being in search results.
export const metadata: Metadata = { title: "Chat", robots: { index: false, follow: false } };

/**
 * The chat shown inside the widget's iframe on a business's website. Which sites may frame
 * it is set by src/proxy.ts (CSP frame-ancestors); this page only needs the business.
 *
 * Being an iframe on *our* origin is the point: the host page's CSS can't restyle it, and
 * its JavaScript can't read the conversation (the same-origin policy keeps them apart).
 */
export default function EmbedPage({ params }: PageProps<"/embed/[key]">) {
  return (
    <Suspense fallback={null}>
      <Embed params={params} />
    </Suspense>
  );
}

async function Embed(props: { params: Promise<{ key: string }> }) {
  const { key } = await props.params;
  const business = await getBusinessByPublicKey(decodeURIComponent(key));
  if (!business) notFound();
  // The public key is public by design (it's in the site's <script> tag).
  return (
    <EmbedChat
      publicKey={business.publicKey}
      businessName={business.name}
      greeting={business.widgetGreeting ?? defaultGreeting(business.name)}
      // Validated "#rrggbb" on save (businessSettingsSchema), so safe in a style attribute.
      accent={{
        background: business.widgetColor,
        color: readableTextColor(business.widgetColor),
      }}
    />
  );
}
