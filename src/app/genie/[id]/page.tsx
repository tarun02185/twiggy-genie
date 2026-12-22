import { DiscoveryPage } from "../../../components/chat/discovery-page";

export const dynamic = "force-dynamic";

export default async function GenieConversation({ params }: { params: Promise<{ id: string }> }) {
  return <DiscoveryPage id={(await params).id} />;
}
