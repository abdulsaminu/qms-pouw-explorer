import Link from "next/link";

export default function NotFound() {
  return (
    <div className="py-16">
      <h1 className="text-[24px] leading-8 font-semibold">Not found</h1>
      <p className="mt-2 text-muted">That page does not exist in this explorer. Block pages take a whole-number height.</p>
      <p className="mt-4">
        <Link href="/blocks">Browse blocks</Link>
      </p>
    </div>
  );
}
