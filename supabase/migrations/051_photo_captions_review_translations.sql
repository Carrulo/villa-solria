-- Captions and review translations for the public site.
-- Additive only: nothing reads these columns until the new site is deployed.

-- Key into messages/*.json → gallery.captions, so a caption exists in every
-- language. alt_text stays as it is (Portuguese, used by the admin).
alter table public.photos add column if not exists caption_key text;

update public.photos p set caption_key = v.k
from (values
  (0,'aerial'),(1,'garden'),(2,'entrance'),(3,'livingKitchen'),(4,'livingKitchen'),(5,'livingGarden'),
  (6,'livingKitchen'),(7,'livingKitchen'),(8,'livingFireplace'),(9,'livingFireplace'),(10,'livingFireplace'),
  (11,'masterBedroom'),(12,'masterBedroom'),(13,'masterBedroom'),(14,'balcony'),
  (15,'doubleBedroom'),(16,'doubleBedroom'),(17,'doubleBedroom'),(18,'twinBedroom'),
  (19,'dining'),(20,'kitchen'),(21,'bathroom'),(22,'bathroom'),(23,'bathroom'),(24,'bathroom'),
  (25,'diningNook'),(26,'kitchen'),(27,'garden'),(28,'garden'),(29,'aerial'),(30,'aerial'),(31,'livingSofa'),
  (32,'beachBoat'),(33,'beachBoat'),(34,'boatRide'),(35,'boatRide'),(36,'beach'),(37,'beach'),(38,'beach'),
  (39,'riaBoats'),(40,'sunset'),(41,'sunset'),(42,'moon'),(44,'kitchenBar'),(45,'deck'),(46,'deck'),(47,'deckHouse')
) as v(so,k)
where p.sort_order = v.so and p.is_visible;

-- {"lang": "<original language>", "en": "...", ...}. The original stays in `comment`.
alter table public.reviews add column if not exists translations jsonb;

update public.reviews set translations = '{"lang":"pt","en":"Five-star accommodation right on the edge of the ria, with a fabulous view! A cosy house with everything you want for a family holiday!","es":"Alojamiento de 5 estrellas, en primera línea de la ría, ¡con una vista fabulosa! Casa acogedora, con todo lo que se busca para unas vacaciones en familia.","de":"Eine 5-Sterne-Unterkunft in erster Reihe an der Ria, mit fabelhafter Aussicht! Ein gemütliches Haus mit allem, was man sich für den Familienurlaub wünscht!"}' where guest_name = 'Ana Lúcia Lopes';
update public.reviews set translations = '{"lang":"pt","en":"The house was well equipped and is very cosy. I recommend it to anyone looking for a family holiday. Bruno was very friendly and his directions were very precise.","es":"La casa estaba bien equipada y es muy acogedora. La recomiendo a quien quiera pasar unas vacaciones en familia. Bruno fue muy simpático y sus indicaciones, muy precisas.","de":"Das Haus war gut ausgestattet und ist sehr gemütlich. Ich empfehle es allen, die einen Familienurlaub verbringen möchten. Bruno war sehr freundlich und seine Hinweise waren sehr genau."}' where guest_name = 'Patricia';
update public.reviews set translations = '{"lang":"pt","en":"Beautiful place, pleasant and quiet neighbourhood, perfect for a weekend. I will definitely be back.","es":"Espacio bonito, barrio agradable y tranquilo, perfecto para un fin de semana. Volveré sin duda.","de":"Schöne Unterkunft, angenehme, ruhige Gegend, perfekt für ein Wochenende. Ich komme auf jeden Fall wieder."}' where guest_name = 'Giancarlo';
update public.reviews set translations = '{"lang":"pt","en":"A house in an excellent location! The view over the ria is incredible. It is a great place to go with family, the bedrooms are spacious and the house is well equipped. Highly recommended!","es":"¡Casa con una ubicación excelente! La vista sobre la ría es increíble. Es un sitio estupendo para ir en familia, los dormitorios son amplios y la casa está bien equipada. ¡Muy recomendable!","de":"Ein Haus in ausgezeichneter Lage! Der Blick auf die Ria ist unglaublich. Ein toller Ort für die Familie, die Zimmer sind geräumig und das Haus ist gut ausgestattet. Sehr zu empfehlen!"}' where guest_name = 'Mariana';
update public.reviews set translations = '{"lang":"pt","en":"Very pleasant house, excellent location, excellent communication with the host. Everything was incredible. Thank you Bruno.","es":"Casa muy agradable, excelente ubicación, excelente comunicación con el anfitrión. Todo fue increíble. Gracias, Bruno.","de":"Sehr angenehmes Haus, ausgezeichnete Lage, ausgezeichnete Kommunikation mit dem Gastgeber. Alles war unglaublich. Danke, Bruno."}' where guest_name = 'Rita';
update public.reviews set translations = '{"lang":"pt","en":"House and host both impeccable. This is our second time and we want to come back next year.","es":"Casa y anfitrión impecables. Es nuestra segunda vez y el año que viene queremos volver.","de":"Haus und Gastgeber tadellos. Wir waren zum zweiten Mal hier und möchten nächstes Jahr wiederkommen."}' where guest_name = 'Elsa';
update public.reviews set translations = '{"lang":"pt","en":"House with all the comforts for a holiday. Bruno is always available.","es":"Casa con todas las comodidades para las vacaciones. Bruno siempre está disponible.","de":"Haus mit allem Komfort für den Urlaub. Bruno ist immer erreichbar."}' where guest_name = 'Vasco';
update public.reviews set translations = '{"lang":"de","pt":"Uma casa muito bonita e espaçosa, com uma vista magnífica sobre a Ria Formosa.","en":"A very lovely, spacious house with a magnificent view of the Ria Formosa.","es":"Una casa muy bonita y espaciosa, con una vista magnífica de la Ría Formosa."}' where guest_name = 'Dorothee';
update public.reviews set translations = '{"lang":"pt","en":"Modern and comfortable house with a lovely terrace. The beds are great.","es":"Casa moderna y cómoda, con una terraza preciosa. Las camas son estupendas.","de":"Modernes, komfortables Haus mit einer schönen Terrasse. Die Betten sind großartig."}' where guest_name = 'Ana';

notify pgrst, 'reload schema';
