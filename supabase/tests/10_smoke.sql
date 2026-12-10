\set ON_ERROR_STOP 1
insert into pkd_code(version,code,level,section,name) values ('2007','J','section','J','Informacja i komunikacja');
insert into pkd_code(version,code,level,section,parent_id,name) select '2007','62','division','J',id,'Działalność związana z oprogramowaniem' from pkd_code where code='J';
insert into pkd_code(version,code,level,section,parent_id,name) select '2007','62.01.Z','subclass','J',id,'Działalność związana z oprogramowaniem' from pkd_code where code='62';
select refresh_pkd_closure();
insert into entity(id,krs,nip,name,legal_form,teryt_voiv,voivodeship) values
 ('00000000-0000-0000-0000-00000000000a','0000000001','5250000001','Alfa Software Sp. z o.o.','sp_zoo','14','mazowieckie'),
 ('00000000-0000-0000-0000-00000000000b','0000000002','5250000002','Beta Łódź Systemy S.A.','sa','10','łódzkie'),
 ('00000000-0000-0000-0000-00000000000c','0000000003','5250000003','Gamma Holding Sp. z o.o.','sp_zoo','14','mazowieckie');
insert into entity_pkd(entity_id,pkd_id,is_primary,source) select e.id,p.id,true,'krs' from entity e, pkd_code p where p.code='62.01.Z';
insert into person(id,first_name,last_name,identity_key) values ('00000000-0000-0000-0000-0000000000f1','Jan','Kowalski','jan|kowalski|8*1');
insert into relationship(target_entity_id,holder_person_id,role,function_title,source) values
 ('00000000-0000-0000-0000-00000000000a','00000000-0000-0000-0000-0000000000f1','board_president','PREZES ZARZĄDU','krs'),
 ('00000000-0000-0000-0000-00000000000b','00000000-0000-0000-0000-0000000000f1','supervisory_board','CZŁONEK RN','krs');
insert into relationship(target_entity_id,holder_entity_id,role,ownership_pct,source) values
 ('00000000-0000-0000-0000-00000000000a','00000000-0000-0000-0000-00000000000c','shareholder',60,'krs'),
 ('00000000-0000-0000-0000-00000000000b','00000000-0000-0000-0000-00000000000c','shareholder',10,'krs');
-- sprawozdania 2024-2025
insert into financial_statement(id,entity_id,period_start,period_end,schema_family,schema_code,pl_variant)
select gen_random_uuid(), e.id, make_date(y,1,1), make_date(y,12,31),'jednostka_inna','JednostkaInnaWZlotych','comparative'
from entity e, generate_series(2024,2025) y;
insert into fs_summary(statement_id,entity_id,fiscal_year,revenue,ebitda,net_profit,total_assets,equity,financial_debt,cash)
select fs.id, fs.entity_id, fs.fiscal_year, 1e6*(1+ascii(right(fs.entity_id::text,1))%5)*(fs.fiscal_year-2020), 2e5, 1e5*(fs.fiscal_year-2022), 5e6, 2e6, 1e6, 3e5
from financial_statement fs;
insert into financial_ratio(statement_id,entity_id,fiscal_year,ros,ebitda_margin,roe)
select s.statement_id,s.entity_id,s.fiscal_year,s.net_profit/s.revenue,s.ebitda/s.revenue,s.net_profit/s.equity from fs_summary s;
select compute_pkd_aggregates(2024::smallint), compute_pkd_aggregates(2025::smallint);
select c.code, a.fiscal_year, a.region, a.size_class, a.entities_reporting, a.revenue_sum, round(a.revenue_yoy,3) yoy, round(a.revenue_yoy_lfl,3) lfl, round(a.net_margin_q2,4) med
  from pkd_aggregate a join pkd_code c on c.id=a.pkd_id where a.region='PL' and a.size_class='all' order by 1,2;
select (graph_neighborhood('00000000-0000-0000-0000-00000000000a', 2))->'nodes' as d2;
select jsonb_array_length(graph_neighborhood('00000000-0000-0000-0000-00000000000a', 4)->'nodes') as nodes_d4,
       jsonb_array_length(graph_neighborhood('00000000-0000-0000-0000-00000000000a', 4, null, 25)->'nodes') as nodes_d4_pct25;
select * from search_all('alfa softwar');
select * from search_all('5250000002');
select * from search_all('kowalski jan');
select name, revenue, rank from pkd_ranking((select id from pkd_code where code='62'), 2025::smallint);
-- RLS jako anon
set role anon;
select count(*) anon_entities from entity;
select first_name from person;
\set ON_ERROR_STOP 0
select identity_key from person;
insert into entity(name,legal_form,krs) values ('x','sp_zoo','0000000009');
select count(*) from etl.run;
reset role;
