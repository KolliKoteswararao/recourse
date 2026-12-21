import React from "react";

export function RecourseLogo({ className = "h-4 w-4" }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 20 20"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      className={className}
      aria-hidden="true"
    >
      <path
        d="M3.5 5.5V3.5H9.5M16.5 14.5V16.5H10.5"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="square"
      />
      <rect
        x="6.25"
        y="6.25"
        width="7.5"
        height="7.5"
        rx="1"
        stroke="currentColor"
        strokeWidth="1.5"
      />
      <path
        d="M12.5 3.5H16.5V7.5M7.5 16.5H3.5V12.5"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="square"
        opacity="0.45"
      />
    </svg>
  );
}
