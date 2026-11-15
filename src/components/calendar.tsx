"use client";

import { useState } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import type { Task } from "@/lib/model";
import { completionDay, localDate, parseDay, shiftDay, shiftMonth } from "@/lib/dates";

/** Month grid of planned and completed tasks; choosing a day opens it in Today. */
export default function Calendar({ tasks, weekStartsOn, onDay }: { tasks: Task[]; weekStartsOn: 0 | 1; onDay: (day: string) => void }) {
  const today = localDate();
  const [month, setMonth] = useState(`${today.slice(0, 7)}-01`);
  const offset = (parseDay(month).getDay() - weekStartsOn + 7) % 7;
  const start = shiftDay(month, -offset);
  const weeks = Math.ceil((offset + new Date(parseDay(month).getFullYear(), parseDay(month).getMonth() + 1, 0).getDate()) / 7);
  const cells = Array.from({ length: weeks * 7 }, (_, index) => shiftDay(start, index));
  const weekdays = weekStartsOn === 1 ? ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"] : ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
  const onDayTasks = (day: string) => tasks.filter((task) => task.completedAt ? completionDay(task.completedAt) === day : task.plannedDate === day);
  return <>
    <div className="page-heading"><div><h1>{parseDay(month).toLocaleDateString("en-GB", { month: "long", year: "numeric" })}<span className="heading-period">.</span></h1></div>
      <div className="date-actions"><button className="icon-button" aria-label="Previous month" onClick={() => setMonth(shiftMonth(month, -1))}><ChevronLeft size={17} /></button><button className="text-button" onClick={() => setMonth(`${today.slice(0, 7)}-01`)}>This month</button><button className="icon-button" aria-label="Next month" onClick={() => setMonth(shiftMonth(month, 1))}><ChevronRight size={17} /></button></div></div>
    <div className="calendar" role="grid" aria-label="Month calendar">
      {weekdays.map((day) => <span key={day} className="calendar-weekday" role="columnheader">{day}</span>)}
      {cells.map((day) => {
        const items = onDayTasks(day);
        return <button key={day} role="gridcell" className={`calendar-day${day.slice(0, 7) !== month.slice(0, 7) ? " outside" : ""}${day === today ? " today" : ""}`} aria-label={`${parseDay(day).toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long" })}, ${items.length} task${items.length === 1 ? "" : "s"}`} onClick={() => onDay(day)}>
          <strong>{parseDay(day).getDate()}</strong>
          {items.slice(0, 3).map((task) => <span key={task.id} className={task.completedAt ? "done" : ""}>{task.title}</span>)}
          {items.length > 3 && <small>+{items.length - 3} more</small>}
        </button>;
      })}
    </div>
  </>;
}
