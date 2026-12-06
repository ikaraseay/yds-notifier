WITH replacements(old_url,new_url) AS (
  VALUES ('https://www.guet.edu.cn/jwc/', 'https://www.guet.edu.cn/gra/6069/list.htm'),
         ('https://www.guet.edu.cn/nyy/', 'https://www.guet.edu.cn/nyy/tzgg_6488/list.htm')
)
UPDATE notification_groups AS g
SET draft=json_set(draft,'$.sources',json((
      SELECT json_group_array(json(CASE WHEN replacement.new_url IS NULL THEN source.value
        ELSE json_object('url',replacement.new_url,'prompt','') END))
      FROM json_each(g.draft,'$.sources') source
      LEFT JOIN replacements replacement ON json_extract(source.value,'$.url')=replacement.old_url
      WHERE replacement.new_url IS NULL OR NOT EXISTS (
        SELECT 1 FROM json_each(g.draft,'$.sources') existing
        WHERE json_extract(existing.value,'$.url')=replacement.new_url
      )
    )),'$.taxonomyPending',json('true')),
    visibility=CASE WHEN visibility='pending' THEN CASE WHEN published IS NULL THEN 'private' ELSE 'public' END ELSE visibility END,
    next_check=0, revision=revision+1
WHERE json_extract(draft,'$.templateId')='research' AND EXISTS (
  SELECT 1 FROM json_each(g.draft,'$.sources') source
  JOIN replacements replacement ON json_extract(source.value,'$.url')=replacement.old_url
);

UPDATE notification_groups AS g
SET published=json_set(published,'$.sources',json((
      SELECT json_group_array(json(source.value)) FROM json_each(g.published,'$.sources') source
      WHERE json_extract(source.value,'$.url')!='https://www.guet.edu.cn/jwc/'
    ))), revision=revision+1, next_check=0
WHERE json_extract(published,'$.templateId')='research' AND EXISTS (
  SELECT 1 FROM json_each(g.published,'$.sources') source WHERE json_extract(source.value,'$.url')='https://www.guet.edu.cn/jwc/'
);
