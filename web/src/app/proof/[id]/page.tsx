import { ProofDetailClient } from "@/components/ProofDetailClient";

export default async function ProofPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  return <ProofDetailClient id={id} />;
}
