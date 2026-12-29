import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { QuboDetail } from "@/components/qubo/QuboDetail";
import { formatHeight, parseHeight } from "@/lib/format";

type Params = { params: Promise<{ height: string }> };

export async function generateMetadata({ params }: Params): Promise<Metadata> {
  const h = parseHeight((await params).height);
  return { title: h != null ? `QUBO problem, block ${formatHeight(h)}` : "QUBO problem" };
}

/** One block's QUBO problem. Renders client-side: nothing is requested from QMS on the server. */
export default async function QuboPage({ params }: Params) {
  const h = parseHeight((await params).height);
  if (h == null) notFound();
  return <QuboDetail key={h} height={h} />;
}
