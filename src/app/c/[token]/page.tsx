import { Chat } from "@/components/Chat";

export const metadata = { title: "Your delivery", robots: { index: false } };

export default async function ChatPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  return <Chat token={token} />;
}
