import { Editor } from "@/components/Editor";

export default async function EditorPage({ params }: { params: Promise<{ id?: string[] }> }) {
  const { id } = await params;
  return <Editor key={id?.[0] ?? "new"} workflowId={id?.[0]} />;
}
