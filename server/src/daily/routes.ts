import { AddTodoRequest, ChangeTodoRequest, Day, DayEnd, DayEntry } from "@meatspace/shared";
import { Hono } from "hono";
import { usersOnly } from "../auth/middleware";
import { withBody } from "../http";
import { errorResponses } from "../spaces/routes";
import { type DailyGoals, DailyGoalsError, TodoNotFoundError } from "./daily";

/** Daily goals under /api/daily, for the user alone: an agent reads it with the daily_goals tool, and can't change it. */
export const dailyRoutes = (daily: DailyGoals) =>
  new Hono()
    .onError((e, c) => {
      if (e instanceof TodoNotFoundError) return c.json({ error: e.message }, 404);
      if (e instanceof DailyGoalsError) return c.json({ error: e.message }, 400);
      return errorResponses(e, c);
    })
    .get("/", usersOnly, (c) => c.json(daily.page()))
    .get("/days/:day", usersOnly, (c) => c.json(daily.entry(Day.parse(c.req.param("day")))))
    .patch("/days/:day", usersOnly, withBody(DayEntry), (c) => {
      daily.correct(Day.parse(c.req.param("day")), c.var.body);
      return c.body(null, 204);
    })
    .post("/todos", usersOnly, withBody(AddTodoRequest), (c) =>
      c.json(daily.addTodo(c.var.body.text, c.var.body.day), 201),
    )
    .patch("/todos/:id", usersOnly, withBody(ChangeTodoRequest), (c) => {
      daily.changeTodo(c.req.param("id"), c.var.body);
      return c.body(null, 204);
    })
    .delete("/todos/:id", usersOnly, (c) => {
      daily.removeTodo(c.req.param("id"));
      return c.body(null, 204);
    })
    .get("/day-end", usersOnly, (c) => c.json({ hour: daily.dayEnd() }))
    .put("/day-end", usersOnly, withBody(DayEnd), (c) => {
      daily.setDayEnd(c.var.body.hour);
      return c.json({ hour: daily.dayEnd() });
    });
