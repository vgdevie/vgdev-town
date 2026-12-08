//! Ярус объекта на тайле: общий выбор верхнего или нижнего яруса для сноса и правок.
//! Объект яруса описывается вертикальным диапазоном `(низ, верх)`; сейчас это дороги
//! и мосты, позже — ЛЭП, ЖД-мосты и монорельс.

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum TileLayer {
    /// Самый высокий ярус тайла (мост над дорогой).
    #[default]
    Upper,
    /// Самый низкий ярус тайла (дорога под мостом).
    Lower,
}

impl TileLayer {
    pub fn from_under_bridge(under_bridge: bool) -> Self {
        if under_bridge {
            Self::Lower
        } else {
            Self::Upper
        }
    }

    pub fn parse(value: &str) -> Option<Self> {
        match value {
            "upper" => Some(Self::Upper),
            "lower" => Some(Self::Lower),
            _ => None,
        }
    }

    /// Объекты одного тайла, лежащие в выбранном ярусе. На тайле с одним ярусом
    /// выбирается он при любом значении.
    pub fn select<R: Ord + Copy, T>(self, objects: Vec<((R, R), T)>) -> Vec<T> {
        let target = match self {
            Self::Upper => objects
                .iter()
                .max_by_key(|(range, _)| range.1)
                .map(|(range, _)| *range),
            Self::Lower => objects
                .iter()
                .min_by_key(|(range, _)| range.0)
                .map(|(range, _)| *range),
        };
        let Some(target) = target else {
            return Vec::new();
        };
        objects
            .into_iter()
            .filter(|(range, _)| *range == target)
            .map(|(_, object)| object)
            .collect()
    }
}
