"use client";
import { CallXray } from "@/components/CallXray";
import { useElder } from "@/lib/elder";

export default function XrayPage() {
  const { elderId, n } = useElder();
  return <CallXray elderId={elderId} n={n} />;
}
