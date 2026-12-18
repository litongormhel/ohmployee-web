"use client"

import { useEffect, useState } from "react"

const TOUR_KEY = "ohmployee_tour_completed"

export function useTour() {
  const [hasCompleted, setHasCompleted] = useState<boolean | null>(null)

  useEffect(() => {
    if (typeof window === "undefined") return
    const completed = localStorage.getItem(TOUR_KEY) === "1"
    setHasCompleted(completed)
  }, [])

  const markCompleted = () => {
    if (typeof window === "undefined") return
    localStorage.setItem(TOUR_KEY, "1")
    setHasCompleted(true)
  }

  return { hasCompleted, markCompleted }
}

export function TourContent({ onClose }: { onClose: () => void }) {
  const { hasCompleted } = useTour()

  useEffect(() => {
    if (hasCompleted) {
      onClose()
    }
  }, [hasCompleted])

  if (hasCompleted) {
    onClose()
    return null
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60">
      <div className="bg-surface-base rounded-2xl p-8 max-w-md w-full border border-border-default shadow-xl">
        <div className="flex items-center justify-between mb-6">
          <h2 className="text-2xl font-extrabold text-text-primary">
            Welcome to OHMployee!
          </h2>
          <button
            onClick={onClose}
            className="text-text-muted hover:text-text-primary transition-colors"
          >
            ✕
          </button>
        </div>

        <p className="text-text-secondary text-lg mb-8">
          We're glad you're here. This tour will show you the basics of getting started.
        </p>

        <div className="space-y-4">
          <div>
            <h3 className="font-medium text-text-primary mb-2">Dashboard</h3>
            <p className="text-text-secondary">
              Your main overview page with quick access to key operations.
            </p>
          </div>

          <div>
            <h3 className="font-medium text-text-primary mb-2">Vacancy Management</h3>
            <p className="text-text-secondary">
              View and manage job vacancies across your stores.
            </p>
          </div>

          <div>
            <h3 className="font-medium text-text-primary mb-2">Requests</h3>
            <p className="text-text-secondary">
              Submit and track employee requests.
            </p>
          </div>

          <div>
            <h3 className="font-medium text-text-primary mb-2">Profile</h3>
            <p className="text-text-secondary">
              Manage your account profile and settings.
            </p>
          </div>
        </div>

        <div className="mt-8 pt-8 border-t border-border-default">
          <button
            onClick={onClose}
            className="w-full py-3 rounded-lg bg-brand-600 text-white font-medium text-sm hover:bg-brand-700 transition-colors"
          >
            Got it! Continue to Dashboard
          </button>
        </div>
      </div>
    </div>
  )
}