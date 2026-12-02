"use client";
import { PeopleMap } from "@/components/PeopleMap";
import { useElder } from "@/lib/elder";

export default function PeoplePage() {
  const { elderId, n } = useElder();
  return <PeopleMap elderId={elderId} n={n} />;
}
