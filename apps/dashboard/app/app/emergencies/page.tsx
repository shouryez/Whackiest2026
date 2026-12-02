"use client";
import { EmergencyTimeline, NearbyHelpCard } from "@/components/EmergencyTimeline";
import { PageTitle } from "@/components/ui";
import { useElder } from "@/lib/elder";

export default function EmergenciesPage() {
  const { elderId, n } = useElder();
  return (
    <div className="space-y-6">
      <PageTitle kicker="Emergency timeline" title={<>Every second, <span className="k-grad-text font-serif font-normal italic">accounted for</span>.</>} sub={`What KaiseHo did after each urgent moment for ${n}: who was told, who was called, who picked up, and when ${n} was connected to family.`} />
      <EmergencyTimeline elderId={elderId} n={n} />
      <NearbyHelpCard elderId={elderId} n={n} />
    </div>
  );
}
