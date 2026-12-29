/** Entry point: lazily loads the menu planet view or the main game by URL parameters. */
import { failStartupLoading, finishStartupLoading } from "./startup-loading";

const parameters = new URLSearchParams(location.search);
const fixture = parameters.get("test") === "menu_planet";

if (fixture || parameters.get("view") === "menu_planet") {
  void import("./ui/menu-planet/view")
    .then(({ showMenuPlanet }) => showMenuPlanet(parameters, fixture))
    .then(finishStartupLoading, failStartupLoading);
} else {
  void import("./main").catch(failStartupLoading);
}
