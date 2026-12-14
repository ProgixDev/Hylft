"use client";

import {
  Sidebar,
  SidebarContent,
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
} from "@/components/ui/sidebar";
import {
  LayoutDashboard,
  ListChecks,
  MessageSquare,
  Dumbbell,
  Users,
  Settings,
  Star,
  UtensilsCrossed,
} from "lucide-react";
import Image from "next/image";
import Link from "next/link";
import { useAuth } from "@/contexts/auth-context";
import type { Permission } from "@/lib/permissions";
import { usePathname } from "next/navigation";

// permission: null = every back-office member (e.g. their own settings)
export const navItems: {
  label: string;
  href: string;
  icon: typeof Users;
  permission: Permission | null;
}[] = [
  { label: "Dashboard", href: "/dashboard", icon: LayoutDashboard, permission: "dashboard.view" },
  { label: "Users", href: "/dashboard/users", icon: Users, permission: "users.view" },
  { label: "Workouts", href: "/dashboard/workouts", icon: Dumbbell, permission: "workouts.view" },
  { label: "Routines", href: "/dashboard/routines", icon: ListChecks, permission: "routines.view" },
  { label: "Featured Exercises", href: "/dashboard/exercises", icon: Star, permission: "exercises.view" },
  { label: "Food Moderation", href: "/dashboard/food-corrections", icon: UtensilsCrossed, permission: "food.view" },
  { label: "Posts", href: "/dashboard/posts", icon: MessageSquare, permission: "posts.view" },
  { label: "Settings", href: "/dashboard/settings", icon: Settings, permission: null },
];

export function AppSidebar() {
  const pathname = usePathname();
  const { can } = useAuth();
  const visibleItems = navItems.filter(
    (item) => item.permission === null || can(item.permission),
  );

  return (
    <Sidebar collapsible="icon">
      <SidebarHeader className="h-14 shrink-0 items-center justify-center border-b border-sidebar-border overflow-hidden px-4">
        <Link href="/dashboard" className="relative flex h-8 items-center justify-center">
          <Image
            src="/Logo.png"
            alt="Hylift"
            width={120}
            height={32}
            className="h-8 w-auto transition-opacity duration-200 ease-linear group-data-[collapsible=icon]:opacity-0"
          />
          <Image
            src="/icon.png"
            alt="Hylift"
            width={1128}
            height={2118}
            className="absolute h-auto w-10 opacity-0 transition-opacity duration-200 ease-linear group-data-[collapsible=icon]:opacity-100"
          />
        </Link>
      </SidebarHeader>

      <SidebarContent>
        <SidebarGroup>
          <SidebarGroupLabel>Navigation</SidebarGroupLabel>
          <SidebarGroupContent>
            <SidebarMenu>
              {visibleItems.map((item) => (
                <SidebarMenuItem key={item.href}>
                  <SidebarMenuButton
                    asChild
                    isActive={pathname === item.href}
                    tooltip={item.label}
                  >
                    <Link href={item.href}>
                      <item.icon />
                      <span>{item.label}</span>
                    </Link>
                  </SidebarMenuButton>
                </SidebarMenuItem>
              ))}
            </SidebarMenu>
          </SidebarGroupContent>
        </SidebarGroup>
      </SidebarContent>
    </Sidebar>
  );
}
