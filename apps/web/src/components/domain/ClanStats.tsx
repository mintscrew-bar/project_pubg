"use client";

import Image from "next/image";
import { motion } from "framer-motion";
import { clanApi } from "@/lib/api-client";
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  Skeleton,
} from "@/components/ui";
import { BarChart2, Trophy, Swords, TrendingUp, Users } from "lucide-react";
import { useQuery } from "@tanstack/react-query";

// ─────────────────────────────────────────────────────────────
// 타입 정의
// ─────────────────────────────────────────────────────────────

interface MemberStat {
  userId: string;
  username: string;
  avatar: string | null;
  wins: number;
  losses: number;
  totalGames: number;
  winRate: number;
}

interface ClanStatsData {
  totalGames: number;
  totalWins: number;
  totalLosses: number;
  winRate: number;
  memberStats: MemberStat[];
}

// ─────────────────────────────────────────────────────────────
// 스켈레톤 로딩 컴포넌트
// ─────────────────────────────────────────────────────────────
function StatsSkeleton() {
  return (
    <div className="space-y-6">
      {/* 집계 카드 그리드 스켈레톤 */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
        {Array.from({ length: 4 }).map((_, i) => (
          <div
            key={i}
            className="bg-bg-secondary border border-bg-tertiary rounded-xl p-4"
          >
            <Skeleton className="h-4 w-16 mb-2" />
            <Skeleton className="h-8 w-20" />
          </div>
        ))}
      </div>

      {/* 멤버 랭킹 테이블 스켈레톤 */}
      <div className="bg-bg-secondary border border-bg-tertiary rounded-xl overflow-hidden">
        <div className="p-4 border-b border-bg-tertiary">
          <Skeleton className="h-5 w-32" />
        </div>
        {Array.from({ length: 5 }).map((_, i) => (
          <div
            key={i}
            className="flex items-center gap-4 p-4 border-b border-bg-tertiary last:border-0"
          >
            <Skeleton className="h-4 w-6 flex-shrink-0" />
            <Skeleton className="h-8 w-8 rounded-full flex-shrink-0" />
            <Skeleton className="h-4 w-24 flex-grow" />
            <Skeleton className="h-4 w-12" />
            <Skeleton className="h-4 w-12" />
            <Skeleton className="h-4 w-12" />
            <Skeleton className="h-4 w-16" />
          </div>
        ))}
      </div>
    </div>
  );
}

// ─────────────────────────────────────────────────────────────
// 집계 카드 컴포넌트
// ─────────────────────────────────────────────────────────────
interface StatCardProps {
  label: string;
  value: string | number;
  icon: React.ReactNode;
  highlight?: boolean;
}

function StatCard({ label, value, icon, highlight }: StatCardProps) {
  return (
    <div
      className={`rounded-xl p-4 border ${
        highlight
          ? "bg-accent-primary/10 border-accent-primary/30"
          : "bg-bg-secondary border-bg-tertiary"
      }`}
    >
      <div className="flex items-center gap-2 text-text-tertiary text-xs mb-1">
        {icon}
        {label}
      </div>
      <p
        className={`text-2xl font-bold ${
          highlight ? "text-accent-primary" : "text-text-primary"
        }`}
      >
        {value}
      </p>
    </div>
  );
}

// ─────────────────────────────────────────────────────────────
// 승률 바 컴포넌트
// ─────────────────────────────────────────────────────────────
function WinRateBar({ winRate }: { winRate: number }) {
  const clampedRate = Math.min(Math.max(winRate, 0), 100);
  const color =
    clampedRate >= 60
      ? "bg-accent-success"
      : clampedRate >= 50
        ? "bg-accent-primary"
        : clampedRate >= 40
          ? "bg-accent-gold"
          : "bg-accent-danger";

  return (
    <div className="flex items-center gap-2">
      <div className="w-16 h-1.5 bg-bg-tertiary rounded-full overflow-hidden">
        <div
          className={`h-full rounded-full transition-all duration-500 ${color}`}
          style={{ width: `${clampedRate}%` }}
        />
      </div>
      <span className="text-xs text-text-secondary w-10 text-right">
        {clampedRate.toFixed(1)}%
      </span>
    </div>
  );
}

// ─────────────────────────────────────────────────────────────
// ClanStats 메인 컴포넌트
// ─────────────────────────────────────────────────────────────

interface ClanStatsProps {
  clanId: string;
}

export function ClanStats({ clanId }: ClanStatsProps) {
  // 서버 조회는 React Query 로 — 효과 안에서 setLoading·setData 를 부르지 않는다
  // (react-hooks/set-state-in-effect). 클랜이 바뀌면 키가 바뀌어 새로 불러온다.
  const statsQuery = useQuery<ClanStatsData>({
    queryKey: ["clan-stats", clanId],
    queryFn: () => clanApi.getClanStats(clanId),
  });
  const stats = statsQuery.data ?? null;
  const isLoading = statsQuery.isLoading;
  const error = statsQuery.isError ? "통계를 불러오는데 실패했습니다." : null;

  if (isLoading) {
    return <StatsSkeleton />;
  }

  if (error || !stats) {
    return (
      <Card className="p-0">
        <CardContent className="p-8 text-center">
          <p className="text-accent-danger">
            {error || "통계 데이터가 없습니다."}
          </p>
        </CardContent>
      </Card>
    );
  }

  return (
    <div className="space-y-6">
      {/* ── 집계 카드 그리드 ── */}
      <motion.div
        className="grid grid-cols-2 md:grid-cols-4 gap-4 stagger-children"
        initial="hidden"
        animate="visible"
        variants={{
          hidden: {},
          visible: { transition: { staggerChildren: 0.08 } },
        }}
      >
        {[
          {
            label: "총 경기수",
            value: stats.totalGames,
            icon: <Swords className="h-3.5 w-3.5" />,
          },
          {
            label: "승률",
            value: `${stats.winRate.toFixed(1)}%`,
            icon: <TrendingUp className="h-3.5 w-3.5" />,
            highlight: true,
          },
          {
            label: "총 승",
            value: stats.totalWins,
            icon: <Trophy className="h-3.5 w-3.5" />,
          },
          {
            label: "총 패",
            value: stats.totalLosses,
            icon: <BarChart2 className="h-3.5 w-3.5" />,
          },
        ].map((card) => (
          <motion.div
            key={card.label}
            variants={{
              hidden: { opacity: 0, y: 12 },
              visible: { opacity: 1, y: 0 },
            }}
          >
            <StatCard
              label={card.label}
              value={card.value}
              icon={card.icon}
              highlight={card.highlight}
            />
          </motion.div>
        ))}
      </motion.div>
    </div>
  );
}
