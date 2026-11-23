import React from 'react';

/** Octopus glyph drawn in the same 24px stroke style as the lucide icon set used across the app. */
export const OctopusIcon: React.FC<React.SVGProps<SVGSVGElement>> = ({ className, ...props }) => (
  <svg
    xmlns="http://www.w3.org/2000/svg"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth={2}
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
    className={className}
    {...props}
  >
    <path d="M6 12c0-4.4 2.7-8 6-8s6 3.6 6 8" />
    <path d="M6 12c0 3-1.5 4.5-3 6" />
    <path d="M9 12c0 3.5-.5 5.5-2 8" />
    <path d="M12 12c0 3 1 5 0 8" />
    <path d="M15 12c0 3.5.5 5.5 2 8" />
    <path d="M18 12c0 3 1.5 4.5 3 6" />
    <circle cx="10" cy="9" r=".6" fill="currentColor" />
    <circle cx="14" cy="9" r=".6" fill="currentColor" />
  </svg>
);
