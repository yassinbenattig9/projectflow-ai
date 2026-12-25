import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { expect, it } from "vitest";
import { AnswerText } from "./Answer";

// the answer given without AI ends with [My work](/app): every address of the app is a link, nothing else is
it("links app addresses only", () => {
  const html = renderToStaticMarkup(<MemoryRouter><AnswerText text="[Home](/app) [KB](/app/kb?q=a) [out](https://evil.test/app) [trick](/apple)" /></MemoryRouter>);
  expect(html.match(/href="[^"]*"/g)).toEqual(['href="/app"', 'href="/app/kb?q=a"']);
});
