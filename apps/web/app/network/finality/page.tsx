import type { Metadata } from "next";
import { Finality } from "@/components/network/Finality";

export const metadata: Metadata = { title: "Finality" };

export default function FinalityPage() {
  return <Finality />;
}
