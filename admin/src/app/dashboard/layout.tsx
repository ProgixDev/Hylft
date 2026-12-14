"use client";

import { AppSidebar, navItems } from "@/components/layout/app-sidebar";
import { Button } from "@/components/ui/button";
import { Separator } from "@/components/ui/separator";
import {
  SidebarInset,
  SidebarProvider,
  SidebarTrigger,
} from "@/components/ui/sidebar";
import { useAuth } from "@/contexts/auth-context";
import { CircleUser, LogOut } from "lucide-react";
import { usePathname, useRouter } from "next/navigation";
import { useEffect } from "react";

const pageTitles: Record<string, string> = {
  "/dashboard": "Dashboard",
  "/dashboard/users": "Users",
  "/dashboard/workouts": "Workouts",
  "/dashboard/routines": "Routines",
  "/dashboard/food-corrections": "Food Moderation",
  "/dashboard/posts": "Posts",
  "/dashboard/exercises": "Featured Exercises",
  "/dashboard/settings": "Settings",
};

export default function DashboardLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const { user, isAuthenticated, isLoading, logout, can } = useAuth();
  const router = useRouter();
  const pathname = usePathname();

  useEffect(() => {
    if (!isLoading && !isAuthenticated) {
      router.replace("/login");
    }
  }, [isAuthenticated, isLoading, router]);

  if (isLoading || !isAuthenticated) {
    return null;
  }

  const pageTitle = pageTitles[pathname] ?? "Dashboard";
  const required = navItems.find((item) => item.href === pathname)?.permission;
  const allowed = !required || can(required);

  return (
    <SidebarProvider>
      <AppSidebar />
      <SidebarInset>
        <header className="sticky top-0 z-10 flex h-14 shrink-0 items-center gap-3 border-b bg-background px-4">
          <SidebarTrigger />
          <Separator orientation="vertical" className="h-5" />
          <span className="text-sm font-medium">{pageTitle}</span>

          <div className="ml-auto flex items-center gap-3">
            <div className="flex items-center gap-2">
              <CircleUser className="h-5 w-5 text-lime" />
              <div className="flex flex-col">
                <span className="text-sm font-medium leading-tight">
                  {user?.name}
                </span>
                <span className="text-xs text-muted-foreground leading-tight">
                  {user?.role}
                </span>
              </div>
            </div>
            <Separator orientation="vertical" className="h-5" />
            <Button
              variant="ghost"
              size="icon"
              className="size-8"
              onClick={logout}
            >
              <LogOut className="h-4 w-4" />
            </Button>
          </div>
        </header>
        <main className="flex-1 overflow-auto p-6">
          {allowed ? (
            children
          ) : (
            <div className="rounded-2xl border border-danger/30 bg-danger/5 p-5 text-sm text-danger">
              Accès refusé : votre rôle ne permet pas d&apos;ouvrir cette page.
            </div>
          )}
        </main>
      </SidebarInset>
    </SidebarProvider>
  );
}
