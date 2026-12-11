-- =============================================================================
-- 2026-12-11d_accounting_email.sql
-- Phase 2b: client Accounting email (where invoices go) + Peachtree customer ID.
-- Run in the Supabase SQL Editor BEFORE deploying the xero function / JS. Safe to re-run
-- (the load only fills blanks; it never overwrites an email someone has typed).
--   * clients.accounting_email      AP address(es) for invoices, ';' between several,
--                                   or a portal note (e.g. Coupa) = Mark as Sent
--   * clients.peachtree_customer_id Peachtree customer ID (Phase 4 open-AR mapping)
--   * clients.xero_email_synced     last value copied to the Xero contact
--   * one-time load: 202 confident Peachtree matches with an email,
--     plus the Peachtree ID only for 147 matched clients with no email
-- =============================================================================
begin;

alter table public.clients add column if not exists accounting_email      text;
alter table public.clients add column if not exists peachtree_customer_id text;
alter table public.clients add column if not exists xero_email_synced     text;

update public.clients c
   set accounting_email      = coalesce(nullif(trim(c.accounting_email),''), v.email),
       peachtree_customer_id = coalesce(c.peachtree_customer_id, v.pt_id)
  from (values
  ('ed5a8179-4933-4c2f-b0e7-3754e61f7776'::uuid, 'info@901d.com', '901D'),  -- 901D
  ('302b1c36-6c87-403c-822a-15728b7014ce'::uuid, 'ap@chesterton.com', 'CHEAW'),  -- A.W. Chesterton
  ('22b9b785-0da1-457e-8cc3-97b070d9c435'::uuid, 'Accounting2@abfoundry.com', 'A&BFOU'),  -- A&B Foundry and Machining
  ('7d26eda4-d3b0-4c15-a499-edb7f32bb206'::uuid, 'usrmmgpaymentrequests@us.abb.com', 'ABBMOT'),  -- ABB Motors and Mechanical Inc
  ('5fef31c2-1d49-4f68-89f2-0deac7c82bf3'::uuid, 'ap@atrcorp.com', 'ADVTEC'),  -- Advanced Tech & Research
  ('0c362f34-6e67-4cbf-ba8a-b17a48167604'::uuid, 'amu.ap@advantecglobal.com', 'ADVMAN'),  -- AdvanTec Manufacturing USA Inc.
  ('46eb8363-375f-40ad-8f0b-bc7d9555ea1f'::uuid, 'julie.graves@adv-edge.com', 'ADVEDG'),  -- AdvantEdge Technology, Inc.
  ('9b76f619-571b-4afa-a747-f3e45640a599'::uuid, 'jazzegorman241@gmail.com', 'ALIANE'),  -- Alithos Anesti, LLC
  ('1bfca573-5597-4eaf-88a2-c883f5456e92'::uuid, 'accounting@ameebay.com', 'AMEBAY'),  -- Amee Bay LLC
  ('c50350a5-7941-4edb-90bd-cac450efd9fb'::uuid, 'AmericanFanAP@FMDefense.com', 'AMEFAN'),  -- American Fan
  ('0db0ee84-aa3e-4639-b73c-51000aa0d118'::uuid, 'invoices@awv.com', 'AMEWAR'),  -- American Warming & Ventilating
  ('23920547-5574-48a8-a2d3-cf8ea2e1e803'::uuid, 'supplier.inquiry@ametek.com', 'AMEAER'),  -- AMETEK Aerospace and Defense
  ('d6edb720-7f6b-4e45-9e41-4038e2607ac2'::uuid, 'ascoinv@dataservondemand.com', 'ASCPOW'),  -- ASCO Power Technologies
  ('464904d2-3bb2-4cfd-b3f1-487e7ca20b9f'::uuid, 'om.accountspayable@utas.utc.com', 'ATLINE'),  -- Atlantic Inertial Systems
  ('4a2d661a-e888-4faa-9eb9-3cf5374ce116'::uuid, 'AVIONICupload@iqbackoffice.com', 'AVIINS'),  -- Avionic Instruments LLC
  ('d0a67c87-e8b2-4152-8707-95e46b64bde2'::uuid, 'ap@aydindisplays.com; eanderson@aydindisplays.com', 'AYDDIS'),  -- Aydin Displays, Inc.
  ('93262f3c-fda5-4cd4-9ef9-dd2d4e7204dc'::uuid, 'ap.mke@badgermagnetics.com; pyang@badgermagnetics.com', 'BADMAG'),  -- Badger Magnetics
  ('54d4f811-7ee8-46c6-8dfc-25a4e50478ca'::uuid, 'ap.es@BAESystems.us', 'BAESYS'),  -- BAE Systems
  ('d0200c0d-f227-41ac-81e9-10352274afb8'::uuid, 'apinvoices@baesystems.us; adam.keller@baesystems.us', 'BAEMIS'),  -- BAE Systems Inc. -  Space & Mission Systems
  ('3f938ee1-87b2-4fad-a0be-65f9d3720034'::uuid, 'ap@bakersheetmetal.com', 'BAKSHE'),  -- Baker Sheet Metal Corporation
  ('75b2a638-9f4d-45a8-8e3e-07878c5c634f'::uuid, 'apinvoices@ballaerospace.com', 'BALAER'),  -- Ball Aerospace & Technologies
  ('c84f9c94-494e-46f2-9ab6-f238e9d1ef9a'::uuid, 'accountspayable@bassettmechanical.com', 'BASMEC'),  -- Bassett Mechanical
  ('9a2e78a4-433d-41ea-b844-ca992eedfb17'::uuid, 'biwap@gdbiw.com', 'BATIROW'),  -- Bath Iron Works Corporation
  ('b8527803-4014-4aa2-9b27-b6702725c78f'::uuid, 'dmims@bbginc.com; kblankenship@bbginc.com', 'BBGINC'),  -- BBG Incorporated
  ('2ede6d2d-6954-4e86-989a-2a30b5540396'::uuid, 'cschiro@bcpowersys.com', 'BCSYS'),  -- BC Systems, Inc.
  ('60492d4e-7889-4a9f-b994-c8a7c783c48f'::uuid, 'aplivonia@herouxdevtek.com', 'BEAAER'),  -- Beaver Aerospace
  ('8184e968-9f8e-4925-ae6f-7dbc9a3a3663'::uuid, 'accounting@becmachine.com', 'BECMAC'),  -- BEC Machine Products
  ('7ea33e9d-0f44-42ba-ac07-912149357027'::uuid, 'ap@bliley.com', 'BLITEC'),  -- Bliley Technologies Inc.
  ('d58bb40d-93aa-4ec9-985f-09c2fe64dc1f'::uuid, 'invoices@bluedanube.com', 'BLUDAN'),  -- Blue Danube Systems
  ('6b1cd076-d029-40a5-8ebb-dd2d9edfa458'::uuid, 'stephanie.bertucco@bray.com', 'BRAYCA'),  -- Bray Controls Canada Corp
  ('3b557d3f-d95a-4a08-a1c1-0e870478d8dc'::uuid, 'accountspayable@bray.com', 'BRACON'),  -- Bray International, Inc.
  ('92d0d619-1ad5-42bc-a5a6-689bb1c1c8a8'::uuid, 'accountsbsystems@yahoo.com', 'BROSYS'),  -- Bromine Systems
  ('40c21bb7-f894-4c44-9ca3-80e7bbb2910d'::uuid, 'AP-Invoice-US@slb.com', 'CAMTEC'),  -- Cameron Technologies US Inc.
  ('3ebdce3b-5950-495d-8950-6a4f2b1eef05'::uuid, 'ap-invoice-us@slb.com', 'CAMSCH'),  -- Cameron, A Schlumberger Company
  ('4d8c456b-a35e-4567-a44f-5e8320279edd'::uuid, 'ap@boldnew.com', 'CARPOW'),  -- Carolina Power Systems of Sumter, Inc
  ('6d64f25c-3a4e-49c1-a20b-3b59564b3675'::uuid, 'ap@carverpump.com', 'CARPUM'),  -- Carver Pump Co.
  ('101757c8-8656-43fb-ae6a-ddc59734f903'::uuid, 'pv_accountspayable@circor.com', 'CIRPOR'),  -- Circor/Portland Valve LLC
  ('30f134da-e17e-4b54-a62b-a8a4f4ac169d'::uuid, 'accounting@ckc.com', 'CKCLAB'),  -- CKC Laboratories, Inc.
  ('9f9964a9-d115-40b2-8786-1cefccf2f791'::uuid, 'accts.rec@magnatrol.com', 'CLACOO'),  -- Clark Cooper Division
  ('b4f11a0b-9b5e-419c-886d-8b4145264cf7'::uuid, 'accounting@clearalign.com', 'CLEALI'),  -- Clear Align
  ('de1e3014-af3b-475e-b434-e585dc776b5d'::uuid, 'rtx.invoices@submit.transcepta.com', 'GOOCMN'),  -- Collins Aerospace
  ('708609ac-2dcf-4be4-9d5d-0eff6219f87c'::uuid, 'acct@comsaco.com', 'COMSAC'),  -- COMSACO, Inc.
  ('56e57ce1-a039-48ae-a303-6458f04734e7'::uuid, 'accounts@continentaltide.com', 'CONTID'),  -- Continental Tide Defense Systems, Inc.
  ('6da73628-05f7-4b8e-8c93-f3a02203e53a'::uuid, 'invoices@controlplusinc.com', 'CONPLU'),  -- Control Plus
  ('0b74a0c9-ffc9-41f0-a74d-e8da996e0674'::uuid, 'ap@cornet.com; vayur@cornet.com', 'CORTEC'),  -- Cornet Technology, Inc.
  ('dd3042ab-d7e4-48d2-b47c-9c5dc2547781'::uuid, 'ap@cospolich.com', 'COSPOL'),  -- Cospolich Inc.
  ('b8bb229a-e3c7-4077-a2a2-db43e27e42f0'::uuid, 'crojas@cunicocorp.com', 'CUNCOR'),  -- Cunico Corporation
  ('6e967e79-4b5e-4acb-b283-0ed2d42bc180'::uuid, 'EPD-AP@curtisswright.com', 'CURWRI'),  -- Curtiss Wright EPD, EMS DIV
  ('08964d04-6c8b-4e4a-9c1e-4c9ea72622c9'::uuid, 'cwright.ttc@curtisswright.com', 'CURTTC'),  -- Curtiss Wright TTC
  ('cd5d8f84-3669-437e-ad87-3c79b2dbd2d5'::uuid, 'SASaccountspayable@curtisswright.com', 'CURWST'),  -- Curtiss-Wright Steam & Air Solutions
  ('cd3c4428-c629-4ca9-b8ba-72a00000cd50'::uuid, 'accounting@cygnusnj.com', 'CYGNUS'),  -- Cygnus LLC
  ('147e8974-7799-4620-9117-a0284a5d33c6'::uuid, 'AP@dtb.com', 'DAYTBRO'),  -- Dayton T. Brown
  ('41458cae-8677-43ec-8f8b-f6c004f4d49c'::uuid, 'accountspayable.dnwt.us@denora.com', 'DENWAT'),  -- De Nora Water Technologies, LLC
  ('62e911ae-9ab6-42f0-b070-d347342006b2'::uuid, 'corp-ap@delphinus.com', 'DELENG'),  -- Delphinus Engineering, Inc.
  ('b2294bda-6727-49da-9efb-163fe31bb901'::uuid, 'kp@derbyshiremachine.com', 'DERMAT'),  -- Derbyshire Machine and Tool Co.
  ('a9e8b8b5-baae-41a6-a840-86d31e92b32f'::uuid, 'bwd@derbyshiremp.com', 'DERMAC'),  -- Derbyshire Marine Products, LLC
  ('e5458c90-bd1f-4088-8249-80d77c6d691a'::uuid, 'accountspayable@dwtusa.com', 'DESWES'),  -- Design West Technologies USA
  ('e047c59a-7a75-4442-86b3-f46ec4330e5d'::uuid, 'marlo.accountspayable@drs.com; michael.chier@drs.com', 'DRSMAR'),  -- DRS Marlo Coil
  ('cdc59cd8-2f38-4163-aa13-078ded271d86'::uuid, 'cborselli@drytechinc.com; chulsish@drytechinc.com', 'DRYTEC'),  -- Drytech Inc.
  ('9d247255-7e97-432f-b60e-dc13728827e6'::uuid, 'dpopovich@dwtechled.com', 'DWTECH'),  -- DW Tech, LLC.
  ('4bf251a0-7b9c-40ce-8cfd-330d2e965aa9'::uuid, 'Purchaseledger@dynamiccontrols.co.uk', 'DYNCON'),  -- Dynamic Controls
  ('fd307b1f-e8c4-4add-a0f3-919292b2b9c2'::uuid, 'courtney@ewyost.com', 'YOSEW'),  -- E.W. Yost Co.
  ('2adc0f7c-aed3-46cf-8125-2f7674a72bbf'::uuid, 'ap@ehstech.email', 'EHSTEC'),  -- EHS Technologies Corporation
  ('743c21f0-a9eb-43ac-b5e8-1d84e630f06f'::uuid, 'tammy.hamlin@eizo.com', 'EIZRUG'),  -- EIZO Rugged Solutions
  ('dc36a23c-4a15-4829-ab36-c0ceddaaeb1a'::uuid, 'us15apinvoices@element.com', 'ELEMAT'),  -- Element Materials Technology
  ('133ecd1c-6201-4f47-9153-8ddf01393bd2'::uuid, 'us15apinvoices@element.com', 'ELEMAT'),  -- Element Materials Technology
  ('915a04dd-514b-4d32-b728-8f6dc8d971fc'::uuid, 'erusso@elitetest.com', 'ELIELEE'),  -- Elite Electronic Engineering, Inc.
  ('1eee9ec4-8857-4fa2-bf84-2a3ada80ed22'::uuid, 'elma.ap@elma.com; pramane.Phommachit@elma.com', 'ELMAEL'),  -- Elma Electronic Inc.
  ('202da440-c1e2-4251-97a6-4587adfe33c3'::uuid, 'accountspayable@energyfocus.com', 'ENEFOC'),  -- Energy Focus, Inc.
  ('25e8d583-08b0-40d0-b8b8-f4b2ab3446a4'::uuid, 'display.invoicing.be@esterline.com', 'ESTBEL'),  -- Esterline Belgium BVBA
  ('008c026d-3311-4520-91e1-2353bf628957'::uuid, 'Submit online thru Coupa Supplier Portal', 'EVOWAT'),  -- Evoqua Water Technologies, LLC
  ('716073cf-b8ed-4a16-bcdf-9713ad824fad'::uuid, 'accounts.payable.salem@fmdefense.com', 'HUNVAL'),  -- Fairbanks Morse Defense
  ('caeb05e6-e6e5-4339-964e-06042d1118a4'::uuid, 'Fairlead_ap@fairlead.com', 'FAIPRE'),  -- Fairlead Integrated
  ('04ea6282-7eb5-4ffc-b863-d695442bc96b'::uuid, 'Fairlead_ap@fairlead.com', 'FAIPRE'),  -- Fairlead Integrated Power & Controls
  ('e555623e-9a13-4fee-bfe9-0c27975a11af'::uuid, 'accounting@fmdefense.com', 'FEDEQU'),  -- Federal Equipment Co.
  ('2c532d2f-1b21-4bf9-805f-e543a72cbf76'::uuid, 'ap_invoices_up@federalsignal.com; smoloney@federalsignal.com', 'FEDSIG'),  -- Federal Signal
  ('ead5a606-8e58-4fb7-95a2-50516a65684e'::uuid, 'ap_mmc@us.fincantieri.com', 'FINMAR'),  -- Fincantieri Marinette Marine
  ('ed4bc566-b439-44b8-992c-cdcaa333fdee'::uuid, 'accounting@fmh-corp.com', 'FMHINC'),  -- FMH, Inc.
  ('a0118656-a15f-428d-a93a-c666dd3b2849'::uuid, 'procurement@gtmicrowave.com', 'GTMICR'),  -- G.T. Microwave
  ('ff7a6006-728e-4b21-9a5d-3d656cb11bff'::uuid, 'eric.wolting@geaerospace.com', 'GEAERO'),  -- GE Aerospace
  ('28a3508f-5077-4e84-aa87-56b28f994d88'::uuid, 'eric.wolting@geaerospace.com; robert.weible@geaerospace.com', 'GEAVIA'),  -- GE Aviation
  ('6764a45a-c25d-4d7f-b8f2-42ad2e62dd19'::uuid, 'gea.edoc.AMER-north@ssc.gea.com', 'GEAMEC'),  -- GEA Mechanical Equipment US, Inc
  ('055a5ba0-8f9a-4e88-87fe-d65f5c060485'::uuid, 'biwap@gdbiw.com', 'BATIROW'),  -- General Dynamics Bath Iron Works
  ('85a1783e-3098-49ef-aad6-7dc8ed5b036e'::uuid, 'gdotsapinvoices@gd-ms.com', 'GENDYNMS'),  -- General Dynamics Mission Systems
  ('2cc82748-bd05-46e4-92a9-311d18fca9c1'::uuid, 'FIN-Accountspayable@nassconorfolk.com', 'GENNAS'),  -- General Dynamics NASSCO Norfolk
  ('dfd56c9b-d1dc-414c-901e-47e960eeef04'::uuid, 'rtx.invoices@submit.transcepta.com', 'GOOCMN'),  -- Goodrich Corp., FSS - SIS MN
  ('0eb6345a-b309-41ef-bcfa-ef45c5d2f0a2'::uuid, 'fus.aphelp@collins.com', 'GOOROH'),  -- Goodrich Corp., FSS-SIS VT
  ('c01e1afd-9267-4790-9c71-06502f364af7'::uuid, 'accountservices@grayhill.com', 'GRAHIL'),  -- Grayhill, Inc.
  ('6d8b9fc5-1405-496a-8846-7a022c908e8c'::uuid, 'ap@grothcorp.com', 'GROCOR'),  -- Groth Corporation
  ('023ecff1-e161-48a5-b3a3-9862d0a1abcb'::uuid, 'ap@haivisionmcs.com', 'HAIMCS'),  -- Haivision MCS
  ('3b269a06-5286-4117-8b57-bb7659a932ec'::uuid, 'herleyaccountspayable@uedi-gbs.com', 'HERLAN'),  -- Herley Industries, Inc.
  ('152b93e4-af22-4247-a45b-3b6259194a13'::uuid, 'Aeroinvoice981162@honeywell.com', 'HONINT'),  -- Honeywell International
  ('ad50483f-4e18-4457-b98c-5d6b77ea4232'::uuid, 'HAFAP@howden.com', 'HOWAME'),  -- Howden American Fan
  ('4bb25574-4c9f-4eaf-8390-338ca4441c33'::uuid, 'accounts.payable.salem@fmdefense.com', 'HUNVAL'),  -- Hunt Valve Company, Inc
  ('8a1febb8-ee25-4f75-b435-0c2cce6cb254'::uuid, 'jean.duncan@hii-ingalls.com; AccountsPayableBox@hii-ingalls.com', 'HUNING'),  -- Huntington Ingalls Inc.
  ('0a1f3b46-5c92-4e62-a241-1a08597878d1'::uuid, 'accountspayable@hydromechanical.com', 'HYDMEC'),  -- Hydro-Mechanical Systems, Inc.
  ('792528eb-2006-4906-9fb5-a27d19e8c8a1'::uuid, 'darko.petrovic@inflotech.com; ryan.johnson@inflotech.com', 'INFTEC'),  -- Inflo Technique Inc
  ('57a68abc-674d-4ac3-8365-e920d9b35252'::uuid, 'accountspayable@ivesmail.com', 'IVEEQU'),  -- Ives Equipment Corporation
  ('5887c401-46ca-4b9f-8b8d-590fcc2d5b5b'::uuid, 'purchasing@jamoody.com', 'JAMOOD'),  -- J.A. Moody
  ('34452514-1b7d-420e-9ab5-8242e720d640'::uuid, 'finance@jaktool.com', 'JAKTOO'),  -- Jaktool Engineered Solutions
  ('2db3ea42-9440-456b-8f4a-393de91a853f'::uuid, 'APInvoicesJameson@JamesonTools.com', 'JAMLLC'),  -- Jameson Tools
  ('9003daa8-eeea-459a-9d12-2b26d3c7a6dc'::uuid, 'payables@jemengineering.com', 'JEMENG'),  -- JEM Engineering
  ('4c1c7b52-5ae3-4fa5-b94a-e5eb0920e677'::uuid, 'apmarineinvoices@par.com; mpetrovay@par.com', 'JERIND'),  -- Jered LLC
  ('d45086c6-2d3d-4c53-82ee-43aff787d817'::uuid, 'apinvoice@jokell.com', 'JOKELL'),  -- Jo-Kell Inc.
  ('57aeff89-d6b4-4fcd-979f-ed3fb07e98e2'::uuid, 'be-jcns-ap@jcifederal.com', 'JOHCON'),  -- Johnson Controls Navy Systems, LLC
  ('d68c7787-ad83-40d7-b013-f249b0d12133'::uuid, 'harrisapinvoices@l3harris.com', 'L3HTEC'),  -- L3Harris Technologies, Inc.
  ('5aa55118-22d0-4f50-8932-b4547ebd366b'::uuid, 'ap@lakeshoresys.com', 'LAKSHO'),  -- Lake Shore Systems, Inc.
  ('e4eb3c4e-d0cd-4a7b-8194-d7a13f21bde2'::uuid, 'apservicepo@Leidos.com', 'LEIPIT'),  -- Leidos Pittsburgh
  ('39b6a6dd-dd9d-4d2b-88d3-7c4b4f76fb75'::uuid, 'apsharedTMP@circor.com; sandra.petersen@circor.com', 'LESCON'),  -- Leslie Controls, Inc.
  ('03dfbd49-071f-4849-a63f-abf7fab66ff9'::uuid, 'AP@lexairinc.com', 'LEXAIR'),  -- Lexair Inc.
  ('daff7a20-a277-4cab-a6a6-0a2d3eba0338'::uuid, 'accounting@LCE.com', 'LIFCYC'),  -- Life Cycle Engineering
  ('8d48a15c-105c-45e5-9ffa-ca1926b017d2'::uuid, 'accounting@ludlums.com', 'LUDMEA'),  -- Ludlum Measurements, Inc.
  ('bcbf2042-6a95-4a41-a1c8-214c76d3950d'::uuid, 'Donna.Keller@Magellan.aero', 'MAGAER'),  -- Magellan Aerospace, Middletown
  ('7ecae898-d417-40ef-9fc7-520e24fc3202'::uuid, 'kwalsh@magwindings.com', 'MAGWIN'),  -- Magnetic Windings Co., Inc.
  ('67374293-b27a-4c66-92cb-3ae42bb3ac54'::uuid, 'accounts.payable@markcpope.com', 'MARCPO'),  -- Mark C. Pope Associates, Inc.
  ('8421042f-aa72-4161-af7a-621cbd6b7be1'::uuid, 'accountspayable@marotta.com; mwojtkielewicz@marotta.com', 'MARSCIC'),  -- Marotta Controls, Inc.
  ('00438036-8c42-48aa-8344-171df9eca13c'::uuid, 'apinvoicemec@marvineng.com', 'MARENG'),  -- Marvin Engineering Co., Inc.
  ('0dda7cd7-14c8-4282-a090-890752dd2669'::uuid, 'MDG_invoices@mckean-defense.com', 'MCKDEF'),  -- McKean Defense Group, LLC
  ('78342ecb-ac33-4097-9dc2-6212dcf0a889'::uuid, 'mcnally-ap@mcnally-industries.com', 'MCNINC'),  -- McNally Industries, LLC.
  ('760f79f8-be93-4205-bac0-0c53a4c79364'::uuid, 'AP@MRO-USA.COM', 'MEGTRO'),  -- Megatron Inc.
  ('3c87b4c5-56a5-459e-8da3-fa4106f4add1'::uuid, 'apmwaveinv@mrcy.com', 'MERSYS'),  -- Mercury Systems
  ('3a643078-7855-42a4-b9bc-a038d9003a28'::uuid, 'ap@microflexinc.com', 'MICROF'),  -- Microflex Inc
  ('bdcc4283-53c8-4ee6-a3b9-51097d65bf74'::uuid, 'accountspayable@milcots.com', 'MILCOT'),  -- Milcots
  ('2d6cb4ca-3791-4901-ae20-b875443e39e1'::uuid, 'apmail@milwaukeevalve.com', 'MILVAL'),  -- Milwaukee Valve
  ('60d6e9dc-f9c6-4e47-8d79-e0959fa1910f'::uuid, 'payables@mbvalves.com; david.bould@mbvalves.com', 'MONBRO'),  -- Montreal Bronze
  ('0eafb42f-dc28-4b34-ac6e-54bfbc2811ab'::uuid, 'accounting@morpac.com', 'MORIND'),  -- Morpac Industries
  ('17a2f745-dfdf-43f9-a610-8c0b8db139ab'::uuid, 'APinvoices@L3Harris.com; daniel.lanzetta@l3harris.com', 'MPSSPD'),  -- MPS SPD Philadelphia
  ('2f83aef8-8bd1-4b89-bec0-74b78fa688fa'::uuid, 'accounting@icmrl.net', 'MRLMAT'),  -- MRL Materials Resources LLC
  ('e0962f35-6e1f-41a9-aebb-36f2d9717935'::uuid, 'accounting@mti-milliren.com', 'MTIMIL'),  -- MTI-Milliren Technologies, Inc.
  ('38c75241-ae8f-4e84-ba11-d86adcca27ed'::uuid, 'joe@muenz-engineeredsales.com', 'MUEENG'),  -- Muenz Engineered Sales Co.
  ('276c3510-725d-4e11-8b40-23dfcdcdf8c9'::uuid, 'invoice@ndieng.com', 'NDIENG'),  -- NDI Engineering Company
  ('12f468ba-f139-4bb7-aeff-cfb9a38661d2'::uuid, 'ap@networkallies.com', 'NETALL'),  -- Network Allies
  ('dfb8a351-b294-4fb2-b2af-27f16df9fff4'::uuid, 'invoices@hii-nns.com', 'NEWNEWS'),  -- Newport News Shipbuilding
  ('6b630a44-b1c9-4669-afaa-82b636853d48'::uuid, 'apdepartment@noblis.org', 'NOBLIS'),  -- Noblis
  ('0adb88db-a2f7-43d1-83e4-b85af160577d'::uuid, 'sfisher@nacontrols.com', 'NORAME'),  -- North American Controls, Inc.
  ('f8bde6bc-32ac-4d70-a930-8e9ce4b8beea'::uuid, 'matthew.spierenburg@navy.mil', 'NSWCMD'),  -- NSWCCD Maryland
  ('b516eeb4-56c7-4823-b615-4365b82e1603'::uuid, 'ap@nuvotronics.com', 'NUVINC'),  -- Nuvotronics, Inc.
  ('2b37ef39-b86e-4484-aaf7-0bef19866d69'::uuid, 'accounting@octalcorporation.com', 'OCTCOR'),  -- Octal Corporation
  ('a272aaff-99d7-4a3d-b710-3ffc07681bbc'::uuid, 'vsomar@orbitintl.com', 'ORBINS'),  -- Orbit Instrument Corp.
  ('fa45833e-dfea-4562-9063-60ef44f48199'::uuid, 'ap@osimaritime.com; bseto@osimaritime.com', 'OSIMAR'),  -- OSI Maritime Systems
  ('edc5715e-6dae-42e9-ba6f-5a47e909e382'::uuid, 'US_PO_Invoice@BakerHughes.com', 'PANMET'),  -- Panametrics LLC
  ('c42ce52e-535f-4f5d-9c13-f1bd8ff1652b'::uuid, 'ssc.apinvoices@onececo.com', 'PEEMAN'),  -- Peerless Mfg. Co.
  ('15c112fd-3ed1-48a9-9725-10dce3828b94'::uuid, 'ap@winsmith.com', 'PEEWIN'),  -- Peerless-Winsmith, Inc.
  ('aecfebfc-048f-436e-aee4-0ac8f48cb617'::uuid, 'accountspayable@proactis.com', 'PERCOM'),  -- Perfect Commerce Global Purchasing, LLC
  ('4efa3988-fa0c-4d58-8cd1-c0550324880a'::uuid, 'TGS_AP@timken.com', 'PHIGEA'),  -- Philadelphia Gear
  ('58d7bc8c-281e-4edf-aacb-258322de947c'::uuid, 'TGS_AP@timken.com', 'PHIGEA'),  -- Philadelphia Gear - Timken Gears & Services, CA
  ('e0a3604c-f02f-4a68-a92e-da4b49747a12'::uuid, 'ap@precisepowersystems.com; asimon@precisepowersystems.com', 'PREPOW'),  -- Precise Power Systems
  ('2da83a19-b30b-49c3-8ef6-2c8e74187d6c'::uuid, 'invoices@princeton.edu', 'PRIUNI'),  -- Princeton University
  ('1ba046b6-dd09-4602-a099-1336e4a08dbf'::uuid, 'AP@prismmaritime.com', 'PRIMAR'),  -- Prism Maritime, LLC
  ('2058cc6e-c939-4603-a17a-a78ff33c0da6'::uuid, 'accounting.promat@etexgroup.com; invoices.us@etexgroup.com', 'PROMAT'),  -- Promat Inc.
  ('0548c93d-10c2-4f06-b236-104aee32da01'::uuid, 'ap@pulseelectronics.com', 'PULSE'),  -- Pulse Electronics
  ('dadc3336-8485-4242-b213-0a3f27cf9cf6'::uuid, 'michelleweeks@pulseruggedized.com', 'PULSER'),  -- PulseR, LLC
  ('12ecbe46-67c6-4c35-b146-86511a38be1d'::uuid, 'Lhimm@pumpsystemsnola.com', 'PUMSYS'),  -- Pump Systems, LLC
  ('8546190d-26f4-4b98-8388-0930875ca5e1'::uuid, 'esabile@qedsysinc.com', 'QEDSYS'),  -- Q.E.D. Systems, Inc.
  ('927b4506-4d07-45e5-9a41-3c632fd4e886'::uuid, 'barbb@railwayspecialties.com', 'RAISPE'),  -- Railway Specialties Corporation
  ('f14c5332-cb7b-438e-ae76-9a8b03e1bfc2'::uuid, 'APInvoices@righthandtech.com', 'RIGTEC'),  -- RightHand Technologies
  ('62b5e6e2-c1ef-4dff-b502-2669bce7dc5b'::uuid, 'jodie.wang@roi-da.com; general@roi-da.com', 'ROIDEF'),  -- ROI Defense Associates
  ('5e788883-faf6-48e6-9156-5e6773aaf656'::uuid, 'accounting@ruggedscience.com', 'RUGSCI'),  -- Rugged Science
  ('0dcdf3bf-af31-45c4-8296-319050759aed'::uuid, 'invoices-pvg-division@samuel.com', 'SAMPRE'),  -- Samuel Pressure Vessel Group
  ('bc230897-8cbf-4e4c-ace3-9c9d54530153'::uuid, 'sargentap@sargentaerospace.com', 'SARAER'),  -- Sargent Aerospace & Defense, Inc.
  ('98e2feeb-dfaf-41e4-8c3f-0c177196a71b'::uuid, 'crublesky@schaeferpower.com', 'SCHINC'),  -- Schaefer Inc.
  ('f1dab0fc-aa8b-4587-9de3-33ed576f60fc'::uuid, 'sa_payables@schneider-electric.com', 'SCHAUT'),  -- Schneider Automation
  ('bd76a3d6-23a3-4d28-bc50-1bcb21b0517d'::uuid, 'be.invoicing@scioteq.com', 'SCIOTQ'),  -- ScioTeq
  ('e27c12d4-30c8-4afa-89e5-74368f6ce55f'::uuid, 'nainvoices@sensiaglobal.com', 'SENSIA'),  -- Sensia
  ('7fc09936-4cf4-4a2b-b97a-c966ae7f0e7d'::uuid, 'scottc@shurjoint.com', 'SHUJOI'),  -- Shurjoint Metals Inc.
  ('de4a8980-fe10-4349-8248-2e78a62c14b7'::uuid, 'ap@swri.org', 'SOURES'),  -- Southwest Research Institute
  ('ceaf4741-e4dd-42ad-9b3c-1c488b6a5393'::uuid, 'spd.ap@l3t.com', 'SPDTEC'),  -- SPD Electrical Systems
  ('49128213-e3f0-4213-88d2-dd53fcecce8d'::uuid, 'mjones53@spiralmetals.com', 'SPIMET'),  -- Spiral Metals Corp
  ('1253ede8-5bf5-4c67-855a-b0576e7a4199'::uuid, 'springcrestpumps@gmail.com', 'SPR'),  -- Springcrest, Inc.
  ('673a1362-269a-41c7-b0f7-687ae9cada17'::uuid, 'Accounting@sssclutch.com', 'SSSCLU'),  -- SSS Clutch Company, Inc.
  ('57d5d07f-6586-46b0-bffb-cfa9ac11073e'::uuid, 'NA-AP-Invoices@sbdinc.com', 'STAWOR'),  -- Stanley Black & Decker, Inc
  ('b0c32ca7-f1b2-43b0-8026-f82036fe35a0'::uuid, 'na-ap-invoices@sbdinc.com', 'STAVID'),  -- Stanley Vidmar
  ('e80f2095-18f9-40c8-97a1-ec891ba970f0'::uuid, 'invoicing@sptech.com', 'SUPELE'),  -- Superior Electric
  ('41f640d0-1b56-4c23-a688-ee89db88673f'::uuid, 'tabetmfg@erols.com', 'TABMAN'),  -- Tabet Manufacturing Co.
  ('fbfa90b1-f386-4069-ab3f-44def63a376e'::uuid, 'tla.phvap@tdk.com', 'TDKLAM'),  -- TDK-Lambda Americas Inc
  ('54de1cb6-22dc-4f41-8c30-7587c488b2c2'::uuid, 'apdepartment.us@te.com', 'TECONN'),  -- TE Connectivity
  ('128b6db1-a84e-41a1-aee3-e70a021098c3'::uuid, 'nestor@theallpower.com', 'TECDYN'),  -- Technology Dynamics
  ('06130d01-0344-4d9c-942d-1ebeec511da0'::uuid, 'apinvoices@tecnicocorp.com', 'TECCOR'),  -- Tecnico Corporation
  ('53c0c396-20d1-4d3e-944e-dc9d5e6be462'::uuid, 'cwright.ttc@curtisswright.com', 'TELTEC'),  -- Teletronics Technology Corp.
  ('496d93a1-13a2-40ad-89f4-529d9654c297'::uuid, 'accounting@berndgroup.com', 'BERGRO'),  -- The Bernd Group
  ('c2613f34-ed09-4066-8f2b-0aa188c30e8a'::uuid, 'subcontracts@thegbsgroup.us', 'GBSGRO'),  -- The GBS Group
  ('607c2129-0fe3-41cb-ba1f-71fa7b275bae'::uuid, 'TA.AP@TOPACES.COM', 'TOPACE'),  -- Top Aces
  ('ed0f0122-8b1e-4a82-8f0b-1d1f470a7771'::uuid, 'AR-AP@TRIADRF.COM', 'TRIRFS'),  -- Triad RF Systems
  ('d30fdc47-924e-417a-825d-aee088c1ca75'::uuid, 'heg.ap@tridentllc.com', 'TRIMAR'),  -- Trident Maritime Systems
  ('f0beabc7-7f96-4723-a4c8-e13f1b9ca11d'::uuid, 'TASS-accountspayable@triumphgroup.com', 'TRIAER'),  -- Triumph Aerospace Systems- Seattle
  ('1de76dad-65f0-40ca-9b16-6d7ada8a8b6c'::uuid, 'nsmolinski@usdynamicscorp.com', 'USDYNC'),  -- U.S. Dynamics Corporation
  ('127f8116-dba2-45e7-b9f8-f7dde22b8c0d'::uuid, 'accountspayable@ultra-os.com', 'ULTMAR'),  -- Ultra Electronics Ocean Systems Inc.
  ('42b20747-2432-40c4-a7d0-47bf4e92d0d9'::uuid, 'apvendton@unifrax.com; Sbrewer@unifrax.com', 'UNIFRA'),  -- Unifrax I, LLC.
  ('cf5c7401-7601-4cfb-a47a-4b2444661658'::uuid, 'ap@uspioneer.net', 'USPION'),  -- US Pioneer Inc.
  ('e044c270-ac52-47b1-a132-cf2bf928ba9d'::uuid, 'accountspayable@valcor.com', 'VALENGC'),  -- Valcor Engineering Corp.
  ('0ede04ac-0bcf-4036-94dd-b0fc346cab6b'::uuid, 'ap@vdcds.com', 'VDCDIS'),  -- VDC Display Systems
  ('8fce797f-63de-4f03-a270-389dd187e66e'::uuid, 'invoices@viega.us', 'VIELLC'),  -- Viega LLC
  ('315aeea2-b114-4b28-99de-b225308b452c'::uuid, 'michaels.greene@att.net', 'VITMOT'),  -- Vita Motivator Company
  ('5581186d-0a8f-44e9-af7d-03b8423d79ad'::uuid, 'Lori@WKDoors.com', 'WALKRE'),  -- Walz & Krenzer, Inc.
  ('ecf6116d-7706-4309-b708-40938fc3d6e9'::uuid, 'accountspayable@wardleonard.com', 'WARLEOE'),  -- Ward Leonard
  ('84a12767-3e8b-4eea-8db9-a6eac1c79974'::uuid, 'mdougherty@warrencontrols.com', 'WARCON'),  -- Warren Controls Inc.
  ('82855772-e5e5-4d53-ab62-5ce630454e4d'::uuid, 'ajuliano@williams-int.com', 'WILINT'),  -- Williams International
  ('d8a459ab-4593-4958-aef3-00aa264233f8'::uuid, 'info@wintebusa.com', 'WINTEB'),  -- Winteb USA, Inc.
  ('5d452663-90e9-400e-9c5d-f15424dca24b'::uuid, 'rwunderlick@wunder-consult.com', 'WUNDER'),  -- Wunderlick Consulting
  ('9deffb1a-8d8a-4a6b-8ad9-449986de9580'::uuid, 'Submit online thru Coupa Supplier Portal', 'EVOWAT'),  -- Xylem
  ('6d71bcd5-c37c-41b5-a33e-352944bffab7'::uuid, 'jennifer.daiuto@ztsystems.com', 'ZTSYST'),  -- ZT Systems
  ('daf9d9e3-a659-466c-af3e-3e4bb8c9670f'::uuid, 'accountspayable.wwc@l3harris.com', 'L3WEST')   -- MPS WWC Tulsa
  ) as v(id, email, pt_id)
 where c.id = v.id;

update public.clients c
   set peachtree_customer_id = coalesce(c.peachtree_customer_id, v.pt_id)
  from (values
  ('8f9c9fb6-ccfb-49e4-89a6-9037f3dc8670'::uuid, 'ACCAPG'),
  ('16c5c9ed-06e0-44f8-abc0-cc4b12e6c7f2'::uuid, 'ADATEC'),
  ('9f70594a-47da-4eab-b3fd-89210af8c14f'::uuid, 'AERCON'),
  ('18a39ee3-317c-4515-b983-1f00ee3410bc'::uuid, 'AGMIND'),
  ('45c79fe6-a869-444f-a6b5-038bfa17291a'::uuid, 'AKRBRA'),
  ('0c1251c4-5c25-4bcc-809c-a3d588bd6aa9'::uuid, 'AMEBOA'),
  ('62e36665-c9ff-42d2-b70a-dcca286c29c2'::uuid, 'AMESET'),
  ('b342290a-838f-4acf-9c21-ddc1d23ec9b9'::uuid, 'ASCOVAL'),
  ('2bf30d8c-a903-473c-94e3-359a2e42d3be'::uuid, 'AZONIX'),
  ('d88aa6e1-c754-48d5-98d3-9dce06979e09'::uuid, 'BAEARM'),
  ('17b81a9b-bd8f-4156-ad32-0d610d447439'::uuid, 'BALDOR'),
  ('b6e811b8-ff6a-46d3-8ef3-49c671e2b077'::uuid, 'BALELE'),
  ('58ddd5c2-19b7-47c3-a43b-a39cf0241c87'::uuid, 'BALLAB'),
  ('2e9d97e6-ea54-43fe-840b-4f51f5b84803'::uuid, 'BESWEL'),
  ('06eb8469-8437-4810-8821-c82870c6981e'::uuid, 'BETFOG'),
  ('8125703a-7908-4378-81aa-5625fbfed9a4'::uuid, 'CARTEC'),
  ('863e1aff-219d-4bcd-99db-38438e894862'::uuid, 'COFTURP'),
  ('f9566c89-945b-4a0c-bbac-2fdba28f364d'::uuid, 'COMINT'),
  ('b639365b-0705-48b8-be6c-e887ccac94b4'::uuid, 'CONVAL'),
  ('38e0dc10-73f5-4556-84e6-6463ba98ff11'::uuid, 'COX&CO'),
  ('292bcf25-d3dc-4799-865a-732efd8b3ece'::uuid, 'DATSTO'),
  ('7494cd0a-f666-4321-ab4c-aa8b93ac954f'::uuid, 'DBINTE'),
  ('04b3347a-b6f9-4ef1-90d8-2abc9f6df215'::uuid, 'DICONF'),
  ('41f51505-fcf5-4780-8ff5-12fecab251e2'::uuid, 'DRERAN'),
  ('c38baa7f-b176-470d-b7bb-60003afb2de4'::uuid, 'DRSAVI'),
  ('4d7ef45e-fa99-43e8-8945-af39c365cb8a'::uuid, 'DRSPCT'),
  ('c06a3ba5-8e75-4167-a851-4d973b593e9f'::uuid, 'DRSPOW'),
  ('504a0187-8d60-41a3-b34e-ea9569d57273'::uuid, 'DRSTCN'),
  ('8debfe7e-4ac7-473e-911e-f64fe2501981'::uuid, 'DSPCON'),
  ('bc809c51-e82d-49cf-8115-fd1f6e335086'::uuid, 'ELDCOR'),
  ('2546682a-9f8c-46c2-ba60-c81601f95a1c'::uuid, 'ELEBOA'),
  ('ccf9d653-e860-4ca1-9efa-5618662a2453'::uuid, 'ELKBRA'),
  ('5d40c61a-ebc7-4d27-8df5-96e3b2c2e42c'::uuid, 'EMEPOW'),
  ('4e909dbb-0ccc-4faa-91d8-c9af558365e0'::uuid, 'EMEPRO'),
  ('807f9892-53e8-467c-a770-8a888acb1c27'::uuid, 'EMSAVI'),
  ('3bdcceda-1d5e-4554-86c0-16663ab88d4a'::uuid, 'FAIPRM'),
  ('df732f4e-3df2-4188-bc35-1412d0d59647'::uuid, 'FILSOL'),
  ('bfd6473f-adea-499c-b736-e97553caa09c'::uuid, 'FINMAN'),
  ('1ed027d8-af94-4af4-bb77-2b61072b6caa'::uuid, 'FLUCON'),
  ('99c8ec21-65d6-4ef9-b443-b623876be423'::uuid, 'FORINC'),
  ('3eba1c03-8bda-489a-a6c5-bed2d4ea9be5'::uuid, 'FROELE'),
  ('9d418505-c8b6-4663-8562-a9312b27e887'::uuid, 'GASTOP'),
  ('25c7755c-4c27-46d8-818d-45560358ebae'::uuid, 'GAYLAB'),
  ('acc5a324-315c-481b-806b-643af57de427'::uuid, 'GEENPO'),
  ('adddf8ea-003b-4288-915c-7fc418f079e8'::uuid, 'GEIPUM'),
  ('f9434c0f-347a-4ae8-9c37-9e866c9ae4b1'::uuid, 'GLETEC'),
  ('6bf26ada-e44f-45bc-9e77-d491e91c57c5'::uuid, 'GLOSFC'),
  ('fcf086bf-9e60-431a-b800-2fad05c217ec'::uuid, 'GREHEC'),
  ('f0b755ef-a7ea-4cca-aadb-491945f4f0fb'::uuid, 'GRICON'),
  ('99b29481-9474-447e-81af-3ba59f5a942d'::uuid, 'GRYTEC'),
  ('c715ca86-9646-4bd0-bbfa-ffd81ae748fc'::uuid, 'HAMMAC'),
  ('b695556b-a157-4a8b-8eed-35ffd983dddb'::uuid, 'HANENES'),
  ('2333fd38-9e9d-4352-b782-199fa5cd6c74'::uuid, 'HAYFLU'),
  ('f6e8046b-5621-4a6a-855b-e540c67222f9'::uuid, 'HONDEF'),
  ('de39ee16-3b37-4a38-9d84-b57f2ec5a2f2'::uuid, 'HOWBUF'),
  ('0d302d12-a416-44a8-b87c-c793bb4aa7d3'::uuid, 'HOWNAI'),
  ('2e0b2749-392f-4e38-8bfe-55fe86e8fd2c'::uuid, 'i2SYST'),
  ('f96369ac-39b3-4f15-aa96-2efe50b66479'::uuid, 'ICISER'),
  ('02ce8ed9-b296-45b0-b854-adde514777f6'::uuid, 'IDSILL'),
  ('8be637ea-315c-46dc-ae95-ca6e959b5e68'::uuid, 'IMASCI'),
  ('cba5dd2d-d583-47a6-87e2-79a46813c105'::uuid, 'IMOPUM'),
  ('a964a65a-bcd7-42af-898d-4236d7314402'::uuid, 'INDLED'),
  ('7c93fda7-9dd4-4483-835d-5d7b01987899'::uuid, 'INGRNC'),
  ('b1708b61-e7dd-4cd8-ae47-6f832238367c'::uuid, 'INNPOW'),
  ('df24f66a-b640-4d75-b2b7-2cfa09a710b6'::uuid, 'INTSEC'),
  ('6a438c45-63cc-48f9-951e-aeb6e3c2baa1'::uuid, 'JMKJMK'),
  ('b8b7394f-bf6e-4f75-981e-8749a692ab1c'::uuid, 'JOHCRA'),
  ('8b1b8949-06ed-4be5-9038-cfe23c562d58'::uuid, 'JUNELB'),
  ('7aff6203-2ef3-4aff-bd01-1314cb728ef8'::uuid, 'JUSGRE'),
  ('d77df023-199d-4576-84da-900d6874ca83'::uuid, 'KEMPOW'),
  ('976a2f15-0251-4277-9d6e-788d677f41d3'::uuid, 'LCDOC'),
  ('03c45f07-d4a9-4eb0-925b-b2a3233c32c5'::uuid, 'LEI'),
  ('9cf5ef26-2a94-4305-90fe-5141642fca69'::uuid, 'LGSINN'),
  ('76960f58-0ad2-4cd0-8ddf-5a42b540eff5'::uuid, 'LIGSCI'),
  ('47a64d66-26c3-41fe-9a10-24913a495b87'::uuid, 'LOCMFC'),
  ('5edb29dc-3bf1-4b4d-b73c-7bf3f0f2fb7c'::uuid, 'LOCRMS'),
  ('d3fbf94b-2f81-4b2c-ac4b-4561bccc6500'::uuid, 'LOGSYS'),
  ('4c06310a-b7b1-463e-b965-92c916b85a44'::uuid, 'LOWMAR'),
  ('9199e1c3-9f9c-434f-aef4-c92ba2abb180'::uuid, 'LPITEC'),
  ('0a52113c-5af8-4053-8a47-1dbd3eab11fb'::uuid, 'MAGNKA'),
  ('24b44fb1-4569-49af-a898-482cafa74026'::uuid, 'MARELE'),
  ('8377feb1-dca6-415f-a3ba-8f0898fb1cb9'::uuid, 'MILSPE'),
  ('28df15bc-f1df-4856-a1c4-43f6995ee9e0'::uuid, 'MILIMG'),
  ('a16757c3-56cf-4738-83fc-8fb924df3919'::uuid, 'MOLEX'),
  ('1fa06af7-aed1-47ff-9eb6-231567182ade'::uuid, 'MOTMOB'),
  ('aa2c1fe7-7940-4197-a10b-e7eb83ce7004'::uuid, 'NATTEC'),
  ('dcf3e109-9ec8-4f7b-96ad-b725a72f5ff5'::uuid, 'NELSTU'),
  ('fe9e94c3-6290-4b9a-91fd-56d3a9dc2979'::uuid, 'NETINT'),
  ('7fe4b9e8-b761-4cf7-b7ca-c287fd93804d'::uuid, 'NILCOR'),
  ('43c3786c-eac3-458b-9886-f0bb51334b56'::uuid, 'NORATL'),
  ('1c683bac-7a4f-4e91-8553-fbb83ea7d2ff'::uuid, 'NORGRSS'),
  ('a90df2a8-16bd-4476-809e-a230f7a7ded1'::uuid, 'NOVELE'),
  ('db48c8d0-72a1-4617-b1ec-f21bb3d4492b'::uuid, 'NSWCB'),
  ('ade1ea53-ba69-4e1c-ab5a-715df8c436ac'::uuid, 'NUTORQ'),
  ('38a49a19-a77a-44ed-9140-7f785bf53268'::uuid, 'OPPPRE'),
  ('43450fd4-519c-4c7d-a2cc-c728991505e0'::uuid, 'ORARES'),
  ('a9474217-0e10-42d3-9f17-c54d6597f220'::uuid, 'OTTENG'),
  ('f6133367-2a5a-45b3-a2d9-f2034e80eb35'::uuid, 'PAELEC'),
  ('db66ac51-7ccc-41ca-b03f-e415f85eb83d'::uuid, 'PACMAR'),
  ('b367d28c-5017-431a-ba7a-37cb0ff09779'::uuid, 'PAUHOL'),
  ('aedf10c1-b69a-462e-8547-db3ae3a227b8'::uuid, 'PCBPIE'),
  ('f676e4c7-3704-4e37-987d-3f7c62f08f2d'::uuid, 'PENTRO'),
  ('a70134b7-6a50-4654-a534-74837c4b9a5d'::uuid, 'PEPCO'),
  ('6da05bdc-c062-401d-a8a1-392cc6fba6d9'::uuid, 'PERCON'),
  ('233551c8-d671-4439-b0a9-843e5d97d176'::uuid, 'PIVPOW'),
  ('318d3f16-fcae-4682-a2db-92183d7a2b69'::uuid, 'POWSPE'),
  ('a40f181a-1e26-4c8b-aefd-0f9f34d89874'::uuid, 'POW'),
  ('e6eddc97-5910-4e32-8421-8db00c1ca175'::uuid, 'PRITEC'),
  ('7a782a9e-bd62-4a0f-995a-f8da5934e658'::uuid, 'PRIPOW'),
  ('fbbe5e0f-8951-4236-a134-7896f42b8854'::uuid, 'QUATRO'),
  ('466af7e0-a03a-4280-ac47-b4d9cd2e7fc4'::uuid, 'QUAMET'),
  ('9dc3311d-5ed4-454c-944a-0424ed9fe322'::uuid, 'QUEENG'),
  ('d779b0dd-b2c1-4379-ba85-3baad4ec840c'::uuid, 'R&PTEC'),
  ('530c8300-9e30-4ad7-b7d5-addc21a17253'::uuid, 'RAMIL'),
  ('a1f90f44-68a1-43bf-8cf2-a751cdb7a9a6'::uuid, 'RAYPRI'),
  ('6d33777d-8575-4b70-b595-badb249e2dc8'::uuid, 'REPBRAS'),
  ('31439328-6810-4360-9343-cc34c4f7f014'::uuid, 'RETTESL'),
  ('3404c8da-8e6e-4289-98ea-43ab9371fa68'::uuid, 'RFCIRU'),
  ('30c8f56b-782b-40b9-99cf-f67293f2609d'::uuid, 'ROCAUT'),
  ('ce99118e-d37b-4dd5-8360-41775685f7d4'::uuid, 'ROLROY'),
  ('c55c0fa7-313b-46b3-861d-0f9768992a53'::uuid, 'ROSAER'),
  ('1eb243d2-3789-4513-8c6d-57556c940842'::uuid, 'SAICCAR'),
  ('a2e68b41-6697-43cb-956f-dd67325f9a69'::uuid, 'SECELE'),
  ('9ff8abb1-1066-4820-beef-31341575b3b4'::uuid, 'SHOSHI'),
  ('f106d31e-7580-4706-a3af-c44cff6fd850'::uuid, 'SIEWAT'),
  ('3d3fce4b-f030-467b-a774-803e57603583'::uuid, 'SMIKOC'),
  ('87d50547-a0ec-4299-9304-e2a69b42288b'::uuid, 'SNCMAN'),
  ('86719cba-3fc1-4988-bdb4-c0a2060a6bdf'::uuid, 'SPEIND'),
  ('be229cf3-3322-4bdf-bc78-8c844ab95bc7'::uuid, 'STIMAR'),
  ('9bffa51e-140b-4854-b70a-68fdd931b606'::uuid, 'TEKTRO'),
  ('c502ebc4-53db-4771-9ce9-e42de9cc5478'::uuid, 'TELCOP'),
  ('02da8fab-83fa-45fe-83c1-70220c6c8c37'::uuid, 'ENTWHI'),
  ('6073ed2b-aeb6-4eab-ba75-d04c1d42bd77'::uuid, 'THEMAC'),
  ('199d3e4c-65a8-4d2c-bac0-a09b331a204c'::uuid, 'THERMA'),
  ('edcee770-d110-41b7-a0cf-0562fedd3131'::uuid, 'THUIND'),
  ('6166d811-f7df-4042-bdd5-6de9dafbc6dc'::uuid, 'TOBHAN'),
  ('8875192a-80b1-4e34-9c8c-be4da92877f5'::uuid, 'TRITEC'),
  ('55618e81-5eac-4aba-ae01-aa35797c20f1'::uuid, 'TRIETD'),
  ('770e457a-11b4-4cd9-bb49-d49b974b58d9'::uuid, 'TRICON'),
  ('d7fcd7b1-1aa5-4442-9b12-5b6b56b93d8d'::uuid, 'TULDEV'),
  ('3ba1fdb1-f9ee-440c-9e23-80873613c9da'::uuid, 'USTECH'),
  ('d77f30b5-4f7b-422c-8679-cc770cb669a1'::uuid, 'VALAUT'),
  ('dbd27680-c72d-40ef-b830-2b308e6ce9ff'::uuid, 'VARSYS'),
  ('0f776967-903d-49c8-b89f-eeb5b521e7ce'::uuid, 'VICAUL'),
  ('c5173b1e-9231-4729-86d5-361175ed42c3'::uuid, 'WFHARR'),
  ('5e0e9661-7863-4417-ad7b-7a16e78cb88c'::uuid, 'WOSUPP'),
  ('ca9e596d-dcb2-465b-b989-e5b8ad94450d'::uuid, 'WHIANA')
  ) as v(id, pt_id)
 where c.id = v.id;

commit;

-- Checks: expect about 202 with an accounting email, 349 with a Peachtree ID
select count(*) filter (where accounting_email is not null)      as with_accounting_email,
       count(*) filter (where peachtree_customer_id is not null) as with_peachtree_id,
       count(*) filter (where accounting_email is not null and accounting_email not like '%@%') as portal_notes
  from public.clients;
