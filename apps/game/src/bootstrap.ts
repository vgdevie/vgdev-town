const parameters = new URLSearchParams(location.search);
const fixture = parameters.get("test") === "menu_planet";

if (fixture || parameters.get("view") === "menu_planet") {
  void import("./ui/menu-planet/view").then(({ showMenuPlanet }) =>
    showMenuPlanet(parameters, fixture),
  );
} else {
  void import("./main");
}
