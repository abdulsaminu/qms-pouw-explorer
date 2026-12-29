import type { Metadata } from "next";
import { DataSources } from "@/components/data/DataSources";

export const metadata: Metadata = { title: "Data sources" };

export default function DataSourcesPage() {
  return <DataSources />;
}
